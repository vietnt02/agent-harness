#!/usr/bin/env node
'use strict';
/**
 * view.cjs: renders a plan (.md) or a diff of docs and skills as one static HTML page for the user to
 * read, on a phone or a desktop. Markdown stays the source: the page is generated, never edited, and
 * never committed. Nothing in the source is dropped, only folded; JS adds filters and the answer builder.
 *
 *   view plan <file.md> [--out-dir <dir>]
 *   view diff --base <ref> [--head <ref>] [--repo <dir>] [--summary-file <f>] [--out-dir <dir>] -- <paths...>
 *   view diff --old <file> --new <file> [--summary-file <f>] [--out-dir <dir>]
 *
 * Prints the page's path, its file:// URL and its size. Opens nothing: the agent shows it in an Orca browser tab
 * beside the chat (ntv-autopilot stages/plan.md step 5), never inline in the chat.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { execFileSync } = require('child_process');
const { sectionBody, BLOCK_LABELS } = require('../hooks/lib/artifact-lint.cjs');

const VERSION = '1';
// Page names change with the source and with this script, so a chat never shows a stale page.
const SELF = (() => { try { return fs.readFileSync(__filename, 'utf8'); } catch { return VERSION; } })();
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

// ---------- plan parsing ----------
function parsePlan(text) {
  const src = norm(text);
  const fm = src.match(/^---\n([\s\S]*?)\n---\n?/);
  const front = fm ? fm[1] : '';
  const body = fm ? src.slice(fm[0].length) : src;
  const field = (k) => (front.match(new RegExp(`^${k}:\\s*(.*)$`, 'm')) || [])[1] || '';
  const approvals = front.split('\n').filter((l) => /^approved(_followup)?:/.test(l)).map((l) => l.replace(/^approved(_followup)?:\s*/, ''));
  const titleM = body.match(/^#\s+(.*)$/m);
  const sections = [];
  const lines = body.split('\n');
  let cur = null;
  let fence = false;
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const h = !fence && l.match(/^##\s+(.*?)\s*$/);
    if (h) { cur = { name: h[1], lines: [] }; sections.push(cur); continue; }
    if (cur) cur.lines.push(l);
  }
  const preamble = (() => {
    const first = lines.findIndex((l) => /^##\s+/.test(l));
    return lines.slice(0, first < 0 ? lines.length : first).filter((l) => !/^#\s+/.test(l)).join('\n').trim();
  })();
  return { status: field('status') || 'không ghi', approvals, title: titleM ? titleM[1] : 'Plan', sections, preamble, body };
}
const sec = (plan, name) => {
  const s = plan.sections.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return s ? s.lines.join('\n') : '';
};

// Steps of an Actions section: numbered or bulleted lines (with the indented lines under them), grouped
// under the plain line that leads them in (e.g. "Repo `x/y`, …:"). A table-shaped Actions gives no steps.
// Plain lines between steps are kept in `leads` (in order); consecutive ones form the group of the steps
// that follow them.
function parseSteps(md) {
  const steps = [];
  const leads = [];
  let group = '';
  let last = null;
  let inLead = false;
  for (const l of norm(md).split('\n')) {
    const m = l.match(/^(?:(\d+)[.)]|[-*+])\s+(.*)$/);
    if (m) { last = { n: m[1] || '', text: m[2], group }; steps.push(last); inLead = false; continue; }
    if (/^\s+\S/.test(l) && last) { last.text += `\n${l.trim()}`; continue; }
    if (l.trim()) {
      leads.push(l.trim());
      group = inLead ? `${group} ${l.trim()}` : l.trim();
      inLead = true;
      last = null;
    } else inLead = false;
  }
  const out = steps.map((s, k) => ({ ...s, n: s.n || String(k + 1), ...describe(s) }));
  out.leads = leads;
  return out;
}

function fieldOf(text, label) {
  const m = text.match(new RegExp(`(?:^|\\s·\\s)${label}:\\s*([^·\\n—]+)`, 'i'));
  return m ? m[1].trim() : '';
}
function describe(s) {
  const t = s.text;
  const first = t.split('\n')[0];
  let title;
  if (first.includes(' · ')) title = first.split(' · ')[0];
  else {
    const colon = first.indexOf(': ');
    const dot = first.search(/[.;](\s|$)/);
    title = colon > 0 && colon <= 90 ? first.slice(0, colon) : dot > 0 && dot <= 90 ? first.slice(0, dot) : first;
    if (title.length > 90) title = `${title.slice(0, 80).replace(/\s+\S*$/, '')}…`;
  }
  // Tier: the `· tier:` field, else a "(tier X" the step or its group lead-in writes; prose that only
  // mentions a tier ("mọi bước tier C") is not one.
  const TIER = /\(\s*tier\s+([AC])(?![\p{L}\p{N}])/iu;
  const tierM = fieldOf(t, 'tier') || ((t.match(TIER) || s.group.match(TIER) || [])[1] || '');
  const tier = tierM ? tierM.toUpperCase().slice(0, 1) : '';
  const decision = /chốt không làm/.test(t) ? 'no' : /chốt làm/.test(t) ? 'yes' : 'open';
  // Repo: the first `code` of the group lead-in ("Repo `x/y`, …:"), else the lead-in's words; with no
  // group, the step's `đích:` field.
  const target = fieldOf(t, 'đích');
  const tick = s.group.match(/`([^`]+)`/);
  const repo = tick ? tick[1] : s.group ? s.group.replace(/[:(].*$/, '').replace(/[`*]/g, '').trim().slice(0, 40) : target.slice(0, 40);
  return { title, tier, decision, repo, full: t !== title };
}

// Open questions: numbered items; `· đề xuất: X vì Y · chọn: a | b` when written in the new format.
function parseQuestions(md) {
  const text = norm(md).trim();
  if (!text || /^\(?(không|không còn|không có|none|-)\)?\.?$/i.test(text)) return [];
  const qs = parseSteps(md).filter((s) => !/^\(?\s*(không|không còn|không có|none)\s*\)?\.?$/i.test(s.text.trim()));
  return qs.map((q0) => {
    // The user's answer, written after the question as `→ bạn: <option>[, <note>]`, is kept apart from it.
    const ans = q0.text.match(/\s*→\s*bạn(?: chọn)?:\s*(.+)$/mu);
    const q = ans ? { ...q0, text: q0.text.replace(ans[0], '') } : q0;
    const choose = fieldOf(q.text, 'chọn');
    const opts = choose ? choose.split('|').map((o) => o.trim()).filter(Boolean) : [];
    // The recommendation, its reason and what follows, split out of "<question> Đề xuất: <rec>, vì <reason>. <rest>"
    // (or the `· đề xuất: <rec> vì <reason>` field) so the card shows them on their own lines.
    // New format: the first line holds the fields, indented lines under it are its detail. Old format: the
    // question may wrap over lines, read as one.
    const lines = q.text.split('\n');
    const fielded = lines[0].includes(' · ');
    const detail = fielded ? lines.slice(1).map((l) => l.trim()).filter(Boolean) : [];
    const flat = (fielded ? lines[0] : q.text).replace(/\s*\n\s*/g, ' ');
    let ask = flat.split(' · ')[0];
    let recText = fieldOf(flat, 'đề xuất');
    let rest = '';
    const m = !recText && flat.match(/^(.*?)\s*Đề xuất:\s*(.*)$/iu);
    if (m) { ask = m[1]; recText = m[2]; }
    const r = recText.match(/^(.+?)(?:,\s*|\s+)vì\s+(.*)$/iu);
    let rec = (r ? r[1] : recText.split(/[.;](?:\s|$)/)[0]).trim();
    let why = r ? r[2] : '';
    if (why) { const end = why.search(/\.(\s|$)/); if (end >= 0) { rest = why.slice(end + 1).trim(); why = why.slice(0, end); } }
    else if (m) rest = recText.slice(rec.length).replace(/^[.;,]\s*/, '').trim();
    rec = rec.replace(/[.,;]$/, '');
    return { n: q.n, text: q.text, title: ask.trim() || q.text.split('\n')[0], rec, why: why.trim(), rest, detail, opts, answer: ans ? ans[1].trim() : '' };
  });
}

// ---------- answers (pure: tested in Node, inlined into the page) ----------
// state: { mode: 'questions'|'final', answers: [{ n, value, note }], other }
const CLOSING = 'Chưa chạy: đây là câu trả lời, chưa phải lời duyệt.';
function buildAnswer(state) {
  const other = String(state.other || '').trim();
  // One line per text: a line break typed in a box would start a clause the hooks read on its own.
  const one = (t) => String(t || '').trim().replace(/\s*\n\s*/g, ' / ');
  if (state.mode === 'final') return other ? `Chưa chạy, sửa plan trước: ${one(other)}` : '';
  const answers = state.answers || [];
  if (!other && !answers.some((a) => one(a.value) || one(a.note))) return '';
  // Every question gets a line: one left blank says so, so a partial answer never reads as a full yes. "Ý khác"
  // opens with "chưa chạy", so whatever it says, the hooks read the message as no approval.
  const lines = answers.map((a) => `${a.n}. ${[one(a.value), one(a.note)].filter(Boolean).join(', ') || '(chưa trả lời)'}`);
  const next = answers.reduce((m, a) => Math.max(m, Number(a.n) || 0), 0) + 1;
  if (other) lines.push(`${next}. Ý khác, chưa chạy: ${one(other)}`);
  // Answers to a question round never run the plan: its last line says so, so no wording in a note or a
  // blank question can read as approval to the hooks; the run waits for "chạy" at the final gate.
  lines.push(CLOSING);
  return lines.join('\n');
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

// ---------- plan page ----------
const KNOWN = ['Goal', 'Hợp đồng đầu ra', 'Business impact', 'Minh hoạ', 'Actions', 'Done when', 'Không làm', 'Open questions',
  'Prerequisites', 'Method', 'Test strategy', 'Files and repos', 'Manifest'];

function changeInfo(prevText, steps) {
  if (prevText == null) return null;
  const prev = new Map(parseSteps(sec(parsePlan(prevText), 'Actions')).map((s) => [s.n, s.text]));
  const now = new Map(steps.map((s) => [s.n, s.text]));
  const added = steps.filter((s) => !prev.has(s.n)).map((s) => s.n);
  const modified = steps.filter((s) => prev.has(s.n) && prev.get(s.n) !== s.text).map((s) => s.n);
  const removed = [...prev.keys()].filter((n) => !now.has(n));
  return { added, modified, removed, prev };
}

function renderPlan(text, opts = {}) {
  const plan = parsePlan(text);
  if (plan.sections.some((x) => STAGE.test(x.name))) return renderStaged(plan, opts);
  const actions = sec(plan, 'Actions');
  const steps = parseSteps(actions);
  const questions = parseQuestions(sec(plan, 'Open questions'));
  const change = changeInfo(opts.prevText, steps);
  const changed = new Set(change ? [...change.added, ...change.modified] : []);
  const st = plan.status.trim();
  const goal = sec(plan, 'Goal').trim();
  const parts = [];

  // Header
  parts.push(`<h1>${inline(plan.title)}</h1>`);
  parts.push(`<div class="meta"><span class="badge b-${/^(draft|approved|done)$/.test(st) ? st : 'st'}">${esc(st)}</span>${
    plan.approvals.map((a) => `Duyệt: ${inline(a)}`).join(' · ')}</div>`);
  if (goal) parts.push(`<div style="margin-top:8px">${blocks(goal)}</div>`);
  if (plan.preamble) parts.push(blocks(plan.preamble));

  // Verdict strip
  const tierC = steps.filter((s) => s.tier === 'C' && s.decision !== 'no');
  const noTier = steps.filter((s) => !s.tier && s.decision !== 'no').length;
  const impact = sec(plan, 'Business impact');
  const costLines = impact.split('\n').filter((l) => /^\s*(?:[-*]\s+)?(?:\*\*)?(?:chi phí|cost)(?![\p{L}])/iu.test(l)).map((l) => l.replace(/^\s*[-*]\s*/, ''));
  const prereqNotReady = sec(plan, 'Prerequisites').split('\n').filter((l) => /sẵn:/.test(l) && !/sẵn:\s*có(?![\p{L}])/u.test(l))
    .map((l) => l.replace(/^\s*[-*]\s*/, ''));
  if (st !== 'done') {
    const v = [];
    v.push(`<div class="row"><b>Câu hỏi còn mở:</b> ${questions.length || 'không'}</div>`);
    v.push(tierC.length ? `<div class="row tierc">Bước tier C (${tierC.length}):</div><ul class="md">${tierC.map((s) => `<li class="tierc">${esc(s.n)}. ${inline(s.text.split('\n')[0])}</li>`).join('')}</ul>`
      : `<div class="row"><b>Không có bước tier C.</b></div>`);
    if (noTier) v.push(`<div class="row"><span class="badge b-none">${noTier} bước chưa ghi tier</span></div>`);
    if (costLines.length) v.push(`<div class="row"><b>Chi phí:</b> ${costLines.map((l) => inline(l.replace(/^(?:\*\*)?(?:chi phí|cost)(?:\*\*)?:\s*(?:\*\*)?/iu, ''))).join('<br>')}</div>`);
    if (prereqNotReady.length) v.push(`<div class="row"><b>Cần làm trước:</b><ul class="md">${prereqNotReady.map((l) => `<li>${inline(l)}</li>`).join('')}</ul></div>`);
    parts.push(`<div class="box verdict">${v.join('')}</div>`);
  }

  // Change banner
  if (change && (change.added.length || change.modified.length || change.removed.length)) {
    const bits = [];
    if (change.added.length) bits.push(`${change.added.length} bước mới (${change.added.join(', ')})`);
    if (change.modified.length) bits.push(`${change.modified.length} bước sửa (${change.modified.join(', ')})`);
    if (change.removed.length) bits.push(`${change.removed.length} bước bỏ (${change.removed.join(', ')})`);
    const gone = change.removed.map((n) => `<li><span class="badge b-gone">bỏ</span>${esc(n)}. ${inline(change.prev.get(n).split('\n')[0])}</li>`).join('');
    const illus = sec(plan, 'Minh hoạ') && opts.prevText != null && sec(parsePlan(opts.prevText), 'Minh hoạ') === sec(plan, 'Minh hoạ')
      ? '<div class="note">Các bước đã đổi nhưng phần Minh hoạ giữ nguyên: có thể đã cũ.</div>' : '';
    parts.push(`<div class="box" style="border-left:4px solid #d97706"><b>Đã đổi từ lần gate trước:</b> ${bits.join(', ')}${gone ? `<ul class="md">${gone}</ul>` : ''}${illus}</div>`);
  } else if (change) {
    parts.push('<div class="note">Các bước không đổi từ lần gate trước.</div>');
  }

  const used = new Set();
  const section = (name, html) => { used.add(name.toLowerCase()); if (html) parts.push(`<h2>${inline(name)}</h2>${html}`); };
  const folded = (name, md, count) => {
    used.add(name.toLowerCase());
    if (!md.trim()) return;
    parts.push(`<details class="fold"><summary>${inline(name)}${count ? ` <span class="note">(${esc(count)})</span>` : ''}</summary>${blocks(md)}</details>`);
  };
  used.add('goal');

  // Summary, contract, illustration
  section('Business impact', impact.trim() ? blocks(impact) : '');
  const contract = sec(plan, 'Hợp đồng đầu ra');
  if (/không đổi hợp đồng/i.test(contract) && contract.trim().split('\n').length <= 2) folded('Hợp đồng đầu ra', contract, 'không đổi hợp đồng');
  else section('Hợp đồng đầu ra', contract.trim() ? blocks(contract) : '');
  section('Minh hoạ', sec(plan, 'Minh hoạ').trim() ? blocks(sec(plan, 'Minh hoạ')) : '');

  // Steps
  used.add('actions');
  if (steps.length) {
    parts.push(`<h2>Các bước</h2>${stepsHtml(steps, change, false)}`);
  } else if (actions.trim()) {
    parts.push(`<h2>Actions</h2>${blocks(actions)}`);
  }

  // Done when: lines the user checks open, Claude's folded
  const done = sec(plan, 'Done when');
  used.add('done when');
  if (done.trim()) {
    const its = parseSteps(done);
    if (its.length && its.leads.length) parts.push(`<h2>Done when</h2>${its.leads.map((g) => `<p>${inline(g)}</p>`).join('')}`);
    const mark = (t) => (/→\s*(đạt|bạn ok)\s*:/.test(t) ? '<span class="done-ok">✓</span> ' : '<span class="done-wait">○</span> ');
    const mine = its.filter((s) => /ai kiểm:\s*bạn/i.test(s.text));
    const rest = its.filter((s) => !/ai kiểm:\s*bạn/i.test(s.text));
    if (mine.length) parts.push(`<h2>Bạn sẽ kiểm</h2><ul class="md" style="list-style:none;padding-left:0">${mine.map((s) => `<li>${mark(s.text)}${inline(s.text).replace(/\n/g, '<br>')}</li>`).join('')}</ul>`);
    if (rest.length) parts.push(`<details class="fold"><summary>Claude kiểm <span class="note">(${rest.filter((s) => /→\s*(đạt|bạn ok)\s*:/.test(s.text)).length}/${rest.length} đạt)</span></summary><ul class="md" style="list-style:none;padding-left:0">${rest.map((s) => `<li>${mark(s.text)}${inline(s.text).replace(/\n/g, '<br>')}</li>`).join('')}</ul></details>`);
    if (!its.length) parts.push(`<h2>Done when</h2>${blocks(done)}`);
  }

  section('Không làm', sec(plan, 'Không làm').trim() ? blocks(sec(plan, 'Không làm')) : '');

  const pre = sec(plan, 'Prerequisites');
  const preLines = pre.split('\n').filter((l) => /sẵn:/.test(l));
  folded('Prerequisites', pre, preLines.length ? `${preLines.length - prereqNotReady.length}/${preLines.length} sẵn` : '');
  for (const name of ['Method', 'Test strategy', 'Files and repos', 'Manifest']) folded(name, sec(plan, name), '');
  used.add('open questions');
  if (!(st === 'draft' && questions.length > 0)) folded('Open questions', sec(plan, 'Open questions'), questions.length ? `${questions.length} câu` : '');
  for (const s of plan.sections) if (!used.has(s.name.toLowerCase())) folded(s.name, s.lines.join('\n'), '');

  // Gate
  const askNow = st === 'draft' && questions.length > 0;
  const g = gateHtml(plan, questions, tierC, parseSteps(sec(plan, 'Open questions')).leads);
  if (g.html) parts.push(g.html);
  let script = g.script;
  parts.push(`<div class="footer">Dựng từ <code>${esc(opts.source || '')}</code>${opts.when ? ` lúc ${esc(opts.when)}` : ''} bằng view.cjs v${VERSION}. Trang chỉ để đọc: sửa plan ở file .md.</div>`);
  if (steps.length) script = filterScript() + script;
  return page(plan.title, parts.join('\n'), script, opts.source);
}


// ---------- plan page, staged layout ----------
// A plan whose parts are numbered (`## 1. Làm gì` …) reads one part at a time: tabs on top,
// Trước / Tiếp at the bottom, a decision strip above that never moves. Nothing is folded; with no JS
// every part shows in order. Inside a part a line `<Label>:` alone opens a sub-block (`Không làm:`).
const STAGE = /^\d+\.\s+/;

// Only the layout's block labels (artifact-lint BLOCK_LABELS) open a block, the same reading the hooks use, never
// inside a fenced code block; text after a label on its line is the block's first line.
function subBlocks(md) {
  const out = [{ label: '', lines: [] }];
  let fence = false;
  for (const l of norm(md).split('\n')) {
    if (/^[ \t]*(```|~~~)/.test(l)) { fence = !fence; out[out.length - 1].lines.push(l); continue; }
    if (fence) { out[out.length - 1].lines.push(l); continue; }
    const m = l.match(/^[ \t]*(?:\*\*)?([\p{L} ]{2,30}):(?:\*\*)?[ \t]*(.*)$/u);
    if (m && BLOCK_LABELS.includes(m[1])) out.push({ label: m[1], lines: m[2].trim() ? [m[2].trim()] : [] });
    else out[out.length - 1].lines.push(l);
  }
  return out.filter((b) => b.label || b.lines.join('').trim());
}

// The sub-block of a part that holds the steps: the first whose items carry a decision (`chốt …`).
function stepBlock(md) {
  const k = subBlocks(md).findIndex((b) => parseSteps(b.lines.join('\n')).some((t) => /chốt/.test(t.text)));
  return k < 0 ? null : k;
}

function stageParts(plan) {
  const stages = plan.sections.filter((x) => STAGE.test(x.name)).map((x) => ({ name: x.name, md: x.lines.join('\n') }));
  const rest = plan.sections.filter((x) => !STAGE.test(x.name)).map((x) => ({ name: x.name, md: x.lines.join('\n') }));
  const find = (re) => stages.find((x) => re.test(x.name));
  const work = stages.find((x) => stepBlock(x.md) != null) || find(/việc|làm gì/i);
  const ask = find(/quyết|câu hỏi/i);
  const check = find(/kiểm/i);
  return { stages: [...stages, ...rest], work, ask, check };
}

function renderStaged(plan, opts) {
  const { stages, work, ask, check } = stageParts(plan);
  const st = plan.status.trim();
  const stepsOf = (md) => { const k = stepBlock(md); return parseSteps(k == null ? '' : subBlocks(md)[k].lines.join('\n')); };
  const steps = work ? stepsOf(work.md) : [];
  const questions = ask ? parseQuestions(ask.md) : [];
  // A previous version in the old layout has no comparable steps: say it was rewritten, mark nothing as new.
  const prevPlan = opts.prevText == null ? null : parsePlan(opts.prevText);
  const rewritten = prevPlan != null && !prevPlan.sections.some((y) => STAGE.test(y.name));
  const prevSteps = prevPlan == null || rewritten ? null : (() => { const pp = stageParts(prevPlan); return pp.work ? stepsOf(pp.work.md) : []; })();
  const change = prevSteps == null ? null : changeFrom(prevSteps, steps);
  const tierC = steps.filter((x) => x.tier === 'C' && x.decision !== 'no');
  const all = norm(plan.body);
  const lineOf = (label) => (all.match(new RegExp(`^${label}:\\s*(.+)$`, 'mi')) || [])[1] || '';
  const notReady = all.split('\n').filter((l) => /·\s*sẵn:/.test(l) && !/sẵn:\s*có(?![\p{L}])/u.test(l)).map((l) => l.replace(/^\s*[-*]\s*/, ''));

  const parts = [];
  parts.push(`<h1>${inline(plan.title)}</h1>`);
  parts.push(`<div class="meta"><span class="badge b-${/^(draft|approved|done)$/.test(st) ? st : 'st'}">${esc(st)}</span>${plan.approvals.map((a) => `Duyệt: ${inline(a)}`).join(' · ')}</div>`);
  if (plan.preamble) parts.push(blocks(plan.preamble));
  if (st !== 'done') {
    const open = questions.filter((q) => !q.answer);
    const v = [`<div class="row"><b>Cần bạn quyết:</b> ${open.length ? `${open.length} câu (phần ${esc(ask.name.match(/^\d+/)[0])})` : questions.length ? `không còn câu nào, ${questions.length} câu đã trả lời` : 'không còn câu nào'}</div>`];
    v.push(tierC.length ? `<div class="row tierc">Bước tier C (${tierC.length}):</div><ul class="md">${tierC.map((x) => `<li class="tierc">${esc(x.n)}. ${inline(x.title)}</li>`).join('')}</ul>` : '<div class="row"><b>Không có bước tier C.</b></div>');
    if (lineOf('Chi phí')) v.push(`<div class="row"><b>Chi phí:</b> ${inline(lineOf('Chi phí'))}</div>`);
    if (notReady.length) v.push(`<div class="row"><b>Cần làm trước:</b><ul class="md">${notReady.map((l) => `<li>${inline(l)}</li>`).join('')}</ul></div>`);
    if (change && (change.added.length || change.modified.length || change.removed.length)) {
      const bits = [];
      if (change.added.length) bits.push(`${change.added.length} bước mới (${change.added.join(', ')})`);
      if (change.modified.length) bits.push(`${change.modified.length} bước sửa (${change.modified.join(', ')})`);
      if (change.removed.length) bits.push(`${change.removed.length} bước bỏ (${change.removed.map((n) => `${n}. ${change.prev.get(n).split('\n')[0]}`).join('; ')})`);
      v.push(`<div class="row" style="color:#b45309"><b>Đã đổi từ lần duyệt trước:</b> ${inline(bits.join(', '))}</div>`);
    }
    if (rewritten) v.push('<div class="row" style="color:#b45309"><b>Đã đổi từ lần duyệt trước:</b> plan viết lại theo mẫu mới, đọc lại toàn bộ.</div>');
    parts.push(`<div class="box verdict">${v.join('')}</div>`);
  }

  const tabs = stages.map((x, i) => `<button type="button" data-i="${i}"${i === 0 ? ' class="on"' : ''}>${inline(x.name)}</button>`).join('');
  parts.push(`<nav class="tabs" id="tabs">${tabs}</nav>`);
  let script = stepsScript();
  stages.forEach((x, i) => {
    const body = [];
    const answered = questions.length > 0 && questions.every((q) => q.answer);
    if (x === ask && questions.length && (st !== 'draft' || answered)) {
      body.push(lockedHtml(plan, questions, parseSteps(x.md).leads));
    } else if (x === ask && st === 'draft' && questions.length) {
      const g = gateHtml(plan, questions, tierC, parseSteps(x.md).leads);
      body.push(g.html.replace(/^<h2>[^<]*<\/h2>/, ''));
      script += g.script;
    } else {
      const sk = x === work ? stepBlock(x.md) : null;
      for (const [bi, b] of subBlocks(x.md).entries()) {
        const md = b.lines.join('\n');
        const inner = [];
        if (x === work && bi === sk && steps.length) {
          const lead = parseSteps(md).leads.filter((l) => /^\p{Lu}[\p{L} ]{1,30}:\s+\S/u.test(l));
          if (lead.length >= 2) body.push(cardsHtml(lead));
          inner.push(stepsHtml(Object.assign(steps.slice(), { leads: steps.leads.filter((l) => !lead.includes(l)) }), change, true));
        } else if (x === check && !b.label && fieldItems(md) == null && !/^\p{Lu}[\p{L} ]{1,30}:\s+\S/um.test(md)) inner.push(checksHtml(md));
        else inner.push(structured(md, b.label, st !== 'done' ? ['chi phí'] : []));
        // A labelled block is its own panel (title bar, border), so blocks never blur into each other's table
        // lines; a before/after table needs no title, its columns say it. Leading cards stay outside.
        if (!b.label) { body.push(inner.join('')); continue; }
        const title = /^trước và sau$/i.test(b.label) && fieldItems(md) ? '' : `<h3>${esc(b.label)}</h3>`;
        body.push(`<div class="panel${/kỹ thuật/i.test(b.label) ? ' tech-box' : ''}">${title}<div class="panel-body">${inner.join('')}</div></div>`);
      }
    }
    if (st === 'draft' && (!questions.length || answered) && x === (ask || stages[stages.length - 1])) {
      const g = gateHtml(plan, [], tierC, []);
      body.push(g.html);
      script += g.script;
    }
    if (st !== 'draft' && x === (ask || stages[stages.length - 1]) && plan.approvals.length) body.push(gateHtml(plan, [], tierC, []).html);
    parts.push(`<section class="stage" data-i="${i}"><h2 class="stage-title">${inline(x.name)}</h2>${body.join('\n')}</section>`);
  });
  parts.push(`<div class="footer">Dựng từ <code>${esc(opts.source || '')}</code>${opts.when ? ` lúc ${esc(opts.when)}` : ''} bằng view.cjs v${VERSION}. Trang chỉ để đọc: sửa plan ở file .md.</div>`);
  script += stageScript();
  return page(plan.title, parts.join('\n'), script, opts.source);
}

// ---------- structured blocks of the staged layout ----------
// Lines "<Label>: <text>" at the top of a part show as cards; a list whose items carry ` · <field>: ` parts
// shows as a table (cards on a phone), one column per field. Values get badges: who checks, ready or not.
const CARD_TONE = { 'chi phí': 'blue', 'rủi ro': 'amber', 'đường lui': 'green', 'hợp đồng đầu ra': 'violet', 'vấn đề': 'amber', 'kết quả': 'green' };
function cardsHtml(lines, skip = []) {
  return `<div class="cards">${lines.filter((l) => !skip.some((k) => l.toLowerCase().startsWith(`${k}:`))).map((l) => {
    const m = l.match(/^(\p{Lu}[\p{L} ]{1,30}):\s+(.*)$/u);
    const tone = CARD_TONE[m[1].toLowerCase()] || 'gray';
    return `<div class="card tone-${tone}"><div class="card-label">${esc(m[1])}</div><div>${inline(m[2])}</div></div>`;
  }).join('')}</div>`;
}
const FIRST_COL = { 'rủi ro và cách chặn': 'Rủi ro', 'cần sẵn': 'Cần', 'không làm': 'Việc', 'trước và sau': 'Việc' };
function fieldItems(md) {
  const its = parseSteps(md);
  if (!its.length || its.leads.length || !its.every((x) => / · [\p{L} ]{1,20}:/u.test(x.text.split('\n')[0]))) return null;
  return its.map((x) => {
    const [head, ...rest] = x.text.split('\n')[0].split(' · ');
    const fields = rest.map((f) => { const m = f.match(/^([\p{L} ]{1,20}):\s*(.*)$/u); return m ? [m[1].trim(), m[2]] : ['', f]; });
    // A result the run appended (`→ đạt: …`, `→ bạn ok: …`) gets its own column, apart from who checks.
    for (const f of fields) {
      const r = f[1].match(/^(.*?)\s*→\s*(đạt|bạn ok)\s*:\s*(.*)$/u);
      if (r) { f[1] = r[1]; fields.push(['kết quả', `${r[2]}: ${r[3]}`]); break; }
    }
    return { head, fields, more: x.text.split('\n').slice(1) };
  });
}
function cellHtml(name, v) {
  const n = name.toLowerCase();
  if (n === 'ai kiểm') return /^bạn/i.test(v) ? `<span class="badge b-you">${inline(v)}</span>` : `<span class="badge b-A">${inline(v)}</span>`;
  if (n === 'kết quả') { const [k, ...e] = v.split(': '); return `<span class="badge b-yes">✓ ${esc(k)}</span> ${inline(e.join(': '))}`; }
  if (n === 'trước') return `<div class="before">${inline(v)}</div>`;
  if (n === 'sau') return `<div class="after">${inline(v)}</div>`;
  if (n === 'sẵn') return /^có(?![\p{L}])/u.test(v) ? `<span class="badge b-yes">✓ ${inline(v)}</span>` : `<span class="badge b-open">${inline(v)}</span>`;
  const done = v.match(/^(.*?)\s*→\s*(đạt|bạn ok)\s*:\s*(.*)$/u);
  if (done) return `${inline(done[1])}<div><span class="badge b-yes">✓ ${esc(done[2])}</span> ${inline(done[3])}</div>`;
  return inline(v);
}
function fieldTable(rows, label) {
  const cols = [];
  rows.forEach((r) => r.fields.forEach(([n]) => { if (n && !cols.includes(n)) cols.push(n); }));
  const first = FIRST_COL[(label || '').toLowerCase()] || 'Mục';
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  return `<div class="tbl ftable"><table><thead><tr><th>${esc(first)}</th>${cols.map((c) => `<th>${esc(cap(c))}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr><td data-label="${esc(first)}"><b>${inline(r.head)}</b>${r.fields.filter(([n]) => !n).map(([, v]) => `<div>${inline(v)}</div>`).join('')}${r.more.length ? `<div class="note">${blocks(r.more.join('\n'))}</div>` : ''}</td>${
      cols.map((c) => { const f = r.fields.find(([n]) => n === c); return `<td data-label="${esc(cap(c))}">${f ? cellHtml(c, f[1]) : ''}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>`;
}
// A sub-block of a part: cards for its leading "Label: text" lines, a table for a fielded list, else markdown.
function structured(md, label, skip) {
  const lines = norm(md).split('\n');
  const lab = [];
  let i = 0;
  while (i < lines.length && (!lines[i].trim() || /^\p{Lu}[\p{L} ]{1,30}:\s+\S/u.test(lines[i]))) { if (lines[i].trim()) lab.push(lines[i]); i++; }
  const out = [];
  if (lab.length >= 2) out.push(cardsHtml(lab, skip)); else if (lab.length) out.push(blocks(lab.join('\n')));
  const rest = lines.slice(i).join('\n');
  if (rest.trim()) { const rows = fieldItems(rest); out.push(rows ? fieldTable(rows, label) : blocks(rest)); }
  return out.join('');
}

// Kiểm thế nào: each check with its mark; the ones the user checks carry a "bạn kiểm" badge.
function checksHtml(md) {
  const its = parseSteps(md);
  if (!its.length) return blocks(md);
  const mark = (t) => (/→\s*(đạt|bạn ok)\s*:/.test(t) ? '<span class="done-ok">✓</span> ' : '<span class="done-wait">○</span> ');
  return `${its.leads.map((x) => `<p>${labelled(x)}</p>`).join('')}<ul class="md checks">${its.map((x) => `<li>${mark(x.text)}${/ai kiểm:\s*bạn/i.test(x.text) ? '<span class="badge b-you">bạn kiểm</span> ' : ''}${inline(x.text).replace(/\n/g, '<br>')}</li>`).join('')}</ul>`;
}

function stageScript() {
  return `(function(){var ss=document.querySelectorAll('section.stage');if(!ss.length)return;var tabs=document.querySelectorAll('#tabs button');document.documentElement.classList.add('staged');
var seen={};function show(i){[].forEach.call(ss,function(s){s.classList.toggle('cur',Number(s.dataset.i)===i)});seen[i]=1;[].forEach.call(tabs,function(t){var k=Number(t.dataset.i);t.classList.toggle('on',k===i);t.classList.toggle('seen',!!seen[k]&&k!==i)});
var n=Object.keys(seen).length,el=document.getElementById('seen');if(el)el.textContent='Bạn đã xem '+n+'/'+ss.length+' phần.';var nav=document.getElementById('tabs'),cur=ss[i];if(window.__vs&&nav&&cur){var top=cur.getBoundingClientRect().top+window.scrollY-nav.offsetHeight-8;if(window.scrollY>top)window.scrollTo(0,top)}window.__vs=1}
document.addEventListener('click',function(e){var b=e.target.closest('#tabs button');if(!b)return;show(Number(b.dataset.i))});
[].forEach.call(document.querySelectorAll('#gate'),function(g){var p=document.createElement('div');p.className='note';p.id='seen';g.insertBefore(p,g.firstChild)});show(0)})();`;
}

function stepsScript() { return filterScript(); }

function changeFrom(prevSteps, steps) {
  const prev = new Map(prevSteps.map((x) => [x.n, x.text]));
  const now = new Map(steps.map((x) => [x.n, x.text]));
  return { added: steps.filter((x) => !prev.has(x.n)).map((x) => x.n), modified: steps.filter((x) => prev.has(x.n) && prev.get(x.n) !== x.text).map((x) => x.n),
    removed: [...prev.keys()].filter((n) => !now.has(n)), prev };
}

// A step's first line under its title in the open layout: the `· field:` parts but tier (shown as a badge),
// the decision mark dropped (a badge too); a line with no fields shows whole when the title cut it.
function openFirst(s) {
  const first = s.text.split('\n')[0];
  if (!first.includes(' · ')) return first !== s.title ? `<div class="full">${inline(first)}</div>` : '';
  const fields = first.replace(/\s*—\s*chốt (?:không )?làm.*$/u, '').split(' · ').slice(1).filter((f) => !/^tier:/i.test(f.trim()));
  return fields.length ? `<div class="full">${fields.map(labelled).join(' · ')}</div>` : '';
}

// The steps list: filter chips, then one row per step (number, repo, tier, decision, change mark).
// `open`: a step's detail lines show under its title instead of behind a tap.
function stepsHtml(steps, change, open) {
  const changed = new Set(change ? [...change.added, ...change.modified] : []);
  const tierC = steps.filter((s) => s.tier === 'C' && s.decision !== 'no');
  const repos = [...new Set(steps.map((s) => s.repo).filter(Boolean))];
  const chip = (f, label, n) => `<button data-f="${esc(f)}">${esc(label)} (${n})</button>`;
  const chips = [`<button data-f="all" class="on">Tất cả (${steps.length})</button>`];
  if (changed.size) chips.push(chip('changed', 'Đã đổi', changed.size));
  if (repos.length > 1) repos.forEach((r) => chips.push(chip(`repo:${r}`, r, steps.filter((s) => s.repo === r).length)));
  if (tierC.length) chips.push(chip('tier:C', 'Tier C', tierC.length));
  const no = steps.filter((s) => s.decision === 'no').length;
  if (no) chips.push(chip('no', 'Chốt không làm', no));
  const undecided = steps.filter((s) => s.decision === 'open').length;
  if (undecided) chips.push(chip('open', 'Chưa chốt', undecided));
  const same = steps.length > 1 && steps.every((s) => s.tier && s.tier === steps[0].tier && s.decision === 'yes');
  const rows = steps.map((s) => {
    const tierB = same ? '' : s.tier ? `<span class="badge b-${s.tier}">${s.tier}</span>` : '<span class="badge b-none">chưa ghi tier</span>';
    const decB = same ? '' : s.decision === 'yes' ? '<span class="badge b-yes">làm</span>' : s.decision === 'no' ? '<span class="badge b-no">không làm</span>' : '<span class="badge b-open">chưa chốt</span>';
    const chg = change && change.added.includes(s.n) ? '<span class="badge b-new">mới</span>' : change && change.modified.includes(s.n) ? '<span class="badge b-mod">sửa</span>' : '';
    const prevDiff = change && change.modified.includes(s.n)
      ? `<div class="full">${(mergedLine(change.prev.get(s.n), s.text) || wordDiff(change.prev.get(s.n), s.text).join('<br>'))}</div>` : '';
    const detail = s.text.split('\n').slice(1);
    const body = open
      ? `${inline(s.title)}${openFirst(s)}${detail.length ? `<div class="full">${blocks(detail.join('\n'))}</div>` : ''}`
      : s.full ? `<details><summary>${inline(s.title)}</summary><div class="full">${blocks(s.text)}</div></details>` : inline(s.title);
    return `<div class="step${changed.has(s.n) ? ' changed' : ''}" data-repo="${esc(s.repo)}" data-tier="${esc(s.tier)}" data-dec="${s.decision}" data-chg="${changed.has(s.n) ? 1 : 0}">`
      + `<div class="top"><span class="num">${esc(s.n)}</span><span class="repo">${esc(s.repo)}</span><span class="kind">${tierB}${decB}${chg}</span></div>`
      + `<div class="ttl">${body}${prevDiff}</div></div>`;
  }).join('');
  const leads = steps.leads.length ? steps.leads.map((x) => `<p>${labelled(x)}</p>`).join('') : '';
  const sameNote = same && !steps.leads.some((l) => new RegExp(`tier\\s+${steps[0].tier}\\b`).test(l)) ? `<div class="note">Cả ${steps.length} bước: tier ${esc(steps[0].tier)}, đã chốt làm.</div>` : '';
  return `${leads}${sameNote}${chips.length > 1 ? `<div class="chips" id="chips">${chips.join('')}</div>` : ''}<div id="steps" class="${repos.length > 1 ? '' : 'one-repo'}${same ? ' no-kind' : ''}">${rows}</div>`;
}

// Part 3 once the plan is approved: the same cards, nothing to press; the chosen option green with ✓, the
// others faded, and a line saying the answers are locked.
function lockedHtml(plan, questions, leads = []) {
  const when = (plan.approvals[0] || '').match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  const cards = questions.map((q) => {
    const own = q.opts.length > 0;
    const recIdx = own && q.rec ? Math.max(0, q.opts.findIndex((o) => o.toLowerCase() === q.rec.toLowerCase())) : 0;
    const opts = own ? q.opts : ['đồng ý', 'không'];
    const pick = q.answer.split(/,\s*/)[0].toLowerCase();
    const matched = opts.some((o) => o.toLowerCase() === pick);
    // An answer that is none of the options shows whole; a matched one shows what follows its comma as a note.
    const note = !matched ? q.answer : q.answer.includes(',') ? q.answer.slice(q.answer.indexOf(',') + 1).trim() : '';
    const tag = `<span class="rec-tag">đề xuất</span>${q.why ? `<span class="why">vì ${inline(q.why)}</span>` : ''}`;
    return `<div class="q"><div class="ask"><b>${esc(q.n)}.</b> ${inline(q.title)}</div>`
      + (q.rest ? `<div class="note" style="margin-top:6px">${inline(q.rest)}</div>` : '')
      + (q.detail.length ? `<div class="note">${blocks(q.detail.join('\n'))}</div>` : '')
      + `<div class="opts locked">${opts.map((o, i) => `<div class="opt${o.toLowerCase() === pick ? ' on' : ' off'}">${inline(own ? o : (i === 0 && q.rec ? `Đồng ý: ${q.rec}` : o))}${i === recIdx && q.rec ? tag : ''}</div>`).join('')}</div>`
      + (q.answer ? (note ? `<div class="note">${matched ? 'Ghi chú của bạn' : 'Câu trả lời của bạn'}: ${inline(note)}</div>` : '') : '<div class="note">Chưa ghi câu trả lời.</div>')
      + '</div>';
  }).join('');
  const head = plan.status.trim() === 'draft' ? 'Bạn đã trả lời các câu dưới; còn chờ chữ "chạy" ở cổng cuối.' : `🔒 Đã duyệt${when ? ` lúc ${esc(when[0])}` : ''}: câu trả lời đã khoá.`;
  return `<div class="gate locked-gate"><div class="note">${head}</div>${leads.map((x) => `<p>${inline(x)}</p>`).join('')}${cards}</div>`;
}

// The gate block for the plan's state: question cards, the final gate, or the approval lines.
function gateHtml(plan, questions, tierC, qLeads) {
  const st = plan.status.trim();
  if (st === 'draft' && questions.length) {
    // Options: the plan's `chọn:` list (its `đề xuất:` marked), else agree with the recommendation / no.
    const cards = questions.map((q) => {
      const own = q.opts.length > 0;
      const recIdx = own && q.rec ? Math.max(0, q.opts.findIndex((o) => o.toLowerCase() === q.rec.toLowerCase())) : 0;
      // The recommended option carries a yellow tag, the same yellow as the recommendation above it.
      // The recommendation lives in its option: a blue "đề xuất" tag, the reason under it.
      const tag = `<span class="rec-tag">đề xuất</span>${q.why ? `<span class="why">vì ${inline(q.why)}</span>` : ''}`;
      const opts = own ? q.opts.map((o, i) => ({ v: o, label: inline(o) + (i === recIdx && q.rec ? tag : '') }))
        : [{ v: 'đồng ý', label: q.rec ? `Đồng ý: ${inline(q.rec)}${tag}` : 'Đồng ý' }, { v: 'không', label: 'Không' }];
      return `<div class="q" data-n="${esc(q.n)}" data-rec="${recIdx}"><div class="ask"><b>${esc(q.n)}.</b> ${inline(q.title)}</div>`
        + (q.rest ? `<div class="note" style="margin-top:6px">${inline(q.rest)}</div>` : '')
        + (q.detail.length ? `<div class="note">${blocks(q.detail.join('\n'))}</div>` : '')
        + `<div class="opts">${opts.map((o) => `<button type="button" data-v="${esc(o.v)}">${o.label}</button>`).join('')}</div>`
        + '<textarea rows="1" data-note placeholder="Ghi chú (tuỳ chọn)"></textarea></div>';
    }).join('');
    return { script: gateScript(), html: `<h2>Cổng duyệt: trả lời ${questions.length} câu hỏi</h2><div class="gate" id="gate" data-mode="questions">`
      + qLeads.map((x) => `<p>${inline(x)}</p>`).join('')
      + '<button type="button" class="btn" id="all-rec">Theo đề xuất tất cả</button>'
      + `${cards}<div class="q"><b>Ý khác</b> <span class="note">(ngoài các câu trên: đổi một bước từ không làm sang làm, thêm hay bớt việc…)</span><textarea id="other" rows="3"></textarea></div>`
      + '<button type="button" class="btn primary" id="copy">Chép câu trả lời</button><span class="note" id="msg"></span>'
      + '<pre class="answer" id="out"></pre><div class="note">Dán vào chat rồi gửi. Không dùng nút cũng được: gõ "1 đồng ý, 2 không".</div></div>' };
  }
  if (st === 'draft') {
    return { script: gateScript(), html: `<h2>Cổng duyệt cuối</h2><div class="gate" id="gate" data-mode="final">`
      + (tierC.length ? `<div class="tierc">Chạy plan là đồng ý cả ${tierC.length} bước tier C ở trên.</div>` : '<div>Không có bước tier C.</div>')
      + '<p class="run">Đồng ý thì trả lời trong chat: <b>chạy</b></p>'
      + '<div class="q"><b>Ý khác</b> <span class="note">(muốn sửa plan trước khi chạy)</span><textarea id="other" rows="3"></textarea></div>'
      + '<button type="button" class="btn primary" id="copy">Chép câu trả lời</button><span class="note" id="msg"></span><pre class="answer" id="out"></pre></div>' };
  }
  if (plan.approvals.length) return { script: '', html: `<h2>Đã duyệt</h2><ul class="md">${plan.approvals.map((a) => `<li>${inline(a)}</li>`).join('')}</ul>` };
  return { script: '', html: '' };
}

function filterScript() {
  return `(function(){var c=document.getElementById('chips');if(!c)return;c.addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;
[].forEach.call(c.querySelectorAll('button'),function(x){x.classList.toggle('on',x===b)});var f=b.dataset.f;
[].forEach.call(document.querySelectorAll('.step'),function(s){var show=f==='all'||(f==='changed'&&s.dataset.chg==='1')||(f==='no'&&s.dataset.dec==='no')||(f==='open'&&s.dataset.dec==='open')||(f.indexOf('repo:')===0&&s.dataset.repo===f.slice(5))||(f.indexOf('tier:')===0&&s.dataset.tier===f.slice(5));s.classList.toggle('hidden',!show)})})})();`;
}

function gateScript() {
  return `var CLOSING=${JSON.stringify(CLOSING)};var buildAnswer=${buildAnswer.toString()};
(function(){var g=document.getElementById('gate');if(!g)return;var mode=g.dataset.mode;var KEY='view-gate:'+document.title;
function state(){return{mode:mode,other:document.getElementById('other').value,answers:[].map.call(g.querySelectorAll('.q[data-n]'),function(q){var on=q.querySelector('.opts button.on');return{n:q.dataset.n,value:on?on.dataset.v:'',note:q.querySelector('[data-note]').value}})}}
function save(){try{var s={other:document.getElementById('other').value,q:[].map.call(g.querySelectorAll('.q[data-n]'),function(q){var on=q.querySelector('.opts button.on');return{i:on?[].indexOf.call(q.querySelectorAll('.opts button'),on):-1,note:q.querySelector('[data-note]').value}})};localStorage.setItem(KEY,JSON.stringify(s))}catch(e){}}
function refresh(){document.getElementById('out').textContent=buildAnswer(state());save()}
try{var s=JSON.parse(localStorage.getItem(KEY)||'null');if(s){document.getElementById('other').value=s.other||'';[].forEach.call(g.querySelectorAll('.q[data-n]'),function(q,k){var v=s.q&&s.q[k];if(!v)return;var bs=q.querySelectorAll('.opts button');if(v.i>=0&&bs[v.i])bs[v.i].classList.add('on');q.querySelector('[data-note]').value=v.note||''})}}catch(e){}
g.addEventListener('click',function(e){var b=e.target.closest('.opts button');if(b){[].forEach.call(b.parentNode.querySelectorAll('button'),function(x){x.classList.toggle('on',x===b&&!b.classList.contains('on'))});refresh()}});
g.addEventListener('input',refresh);
var all=document.getElementById('all-rec');if(all)all.addEventListener('click',function(){[].forEach.call(g.querySelectorAll('.q[data-n]'),function(q){var bs=q.querySelectorAll('.opts button');[].forEach.call(bs,function(x,i){x.classList.toggle('on',i===Number(q.dataset.rec||0))})});refresh()});
document.getElementById('copy').addEventListener('click',function(){var t=buildAnswer(state());document.getElementById('out').textContent=t;var m=document.getElementById('msg');
if(!t){m.textContent=' Chưa có gì để chép.';return}
function fallback(){var r=document.createRange();r.selectNodeContents(document.getElementById('out'));var sel=getSelection();sel.removeAllRanges();sel.addRange(r);var ok=false;try{ok=document.execCommand('copy')}catch(e){}m.textContent=ok?' Đã chép. Dán vào chat rồi gửi.':' Không chép tự động được: nhấn giữ ô dưới để chép.'}
if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(function(){m.textContent=' Đã chép. Dán vào chat rồi gửi.'},fallback)}else fallback()});
refresh()})();`;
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
  if (cmd === 'plan') {
    const src = o._[1];
    if (!src) throw new Error('thiếu file plan: view plan <file.md>');
    const text = fs.readFileSync(src, 'utf8');
    const dir = outDir(o['out-dir']);
    const base = path.basename(src, '.md');
    const snap = path.join(dir, `.view-${base}.json`);
    let mem = {};
    try { mem = JSON.parse(fs.readFileSync(snap, 'utf8')); } catch { /* first render of this plan here */ }
    const h = hash4(text + SELF);
    // "Đã đổi" compares with the last different text of the plan: a re-render of the same text (the hook, a new
    // script) keeps the same comparison instead of comparing the plan with itself.
    const same = mem.text === text;
    const prevText = same ? mem.prev : mem.text;
    const html = renderPlan(text, { source: path.resolve(src), when: nowStr(), prevText: prevText == null ? undefined : prevText });
    // Written whole then renamed: two renders at once never leave a torn snapshot.
    if (!same) {
      const tmp = `${snap}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ text, prev: mem.text == null ? null : mem.text }));
      fs.renameSync(tmp, snap);
    }
    return emit(dir, `plan-${base}-${h}.html`, html);
  }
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
  process.stderr.write('Dùng: view plan <file.md> | view diff --base <ref> [--head <ref>] -- <paths> | view diff --old <a> --new <b>\n');
  process.exitCode = 2;
  return null;
}

module.exports = { renderPlan, renderDiff, parsePlan, parseSteps, parseQuestions, buildAnswer, fileDiff, wordDiff, blocks, inline, esc };

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (e) { process.stderr.write(`view: ${e.message}\n`); process.exitCode = 1; }
}
