'use strict';
/**
 * artifact-lint.cjs - the fixed headings and labels of the ntv-autopilot templates (templates/plan.md,
 * templates/plan.html read as text through lib/plan-file.cjs, templates/spec.md), checked where the artifact passes a gate. Reads headings and labels only, never
 * prose: a lint that guessed from wording would be patched case by case, the loop this ends.
 * A field proves the step was written down, not that it was thought through: each asks for a pointer
 * (a file, a command, a name) the reviewer can check.
 */
const fs = require('fs');

const PLAN_HEADINGS = ['Goal', 'Hợp đồng đầu ra', 'Business impact', 'Method', 'Actions', 'Files and repos', 'Done when',
  'Test strategy', 'Prerequisites', 'Không làm', 'Open questions'];
const PLAN_FIELDS = ['Vấn đề', 'Playbook', 'Nguyên tắc'];
// The three-part layout (templates/plan.md): numbered parts, each holding `<Label>:` blocks. A plan is in it
// when a level-2 heading opens with a number; older plans keep the headings above, and every reader takes both.
const STAGED_PARTS = ['1. Làm gì', '2. Được mất và cách kiểm', '3. Cần bạn quyết'];
const STAGED_BLOCKS = { 'Trước và sau': ['trước:', 'sau:'], 'Việc sẽ làm': [], 'Không làm': [],
  'Rủi ro và cách chặn': ['chặn bằng:', 'tầng:', 'ai kiểm:'], 'Cần sẵn': ['kiểm:', '→', 'sẵn:'], 'Kỹ thuật': [] };
const STAGED_FIELDS = ['Chi phí', 'Từ khi nào', 'Đường lui', 'Hợp đồng đầu ra', 'Giả định', 'Thiết kế', 'Thư mục', 'Playbook', 'Nguyên tắc'];
// Only these labels open a block: any other "Words:" line (a lead-in such as "Trong repo X:") is block content.
const BLOCK_LABELS = Object.keys(STAGED_BLOCKS);
const blockStart = (label) => new RegExp(`^[ \\t]*(?:\\*\\*)?${esc(label)}:(?:\\*\\*)?[ \\t]*(.*)$`);
const anyBlockStart = (l) => BLOCK_LABELS.some((b) => blockStart(b).test(l));
const SPEC_FIELDS = ['Lệnh test của repo', 'Docs của repo phải đọc', 'Mâu thuẫn'];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bodyOf = (text) => String(text || '').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');

// The value after `<label>:` at a line start (bullet and bold allowed), or null when the label is absent.
// A label alone on its line takes the block under it: the bullet, numbered, indented or fenced lines that
// follow (blank lines before them skipped), up to a blank line or any other line (a heading, a label,
// prose); a fenced block is taken whole.
const BLOCK_START = /^(?:[ \t]*[-*+][ \t]+\S|[ \t]*\d+[.)][ \t]+\S|[ \t]+\S|[ \t]*```)/;
function fieldValue(text, label) {
  const lines = String(text || '').split(/\r?\n/);
  const re = new RegExp(String.raw`^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?${esc(label)}(?:\*\*)?:(?:\*\*)?[ \t]*(.*)$`);
  const at = lines.findIndex((l) => re.test(l));
  if (at < 0) return null;
  const same = lines[at].match(re)[1].trim();
  if (same) return same;
  let i = at + 1;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i >= lines.length || !BLOCK_START.test(lines[i])) return '';
  const block = [];
  let fence = false;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (!fence && !BLOCK_START.test(l)) break;
    if (/^[ \t]*```/.test(l)) fence = !fence;
    block.push(l.trim());
  }
  return block.join('\n');
}

const isStaged = (body) => /^##[ \t]+\d+\.[ \t]/m.test(String(body || ''));

// The lines of a `<Label>:` block of the three-part layout (one of BLOCK_LABELS): text after the label on its
// own line, then every line up to the next block label or `## ` heading; '' when the label is absent.
function planBlock(body, label) {
  const lines = String(body || '').split('\n');
  // Lines inside a fenced code block never open or close a block.
  let fence = false;
  const inFence = lines.map((l) => { const was = fence; if (/^[ \t]*(```|~~~)/.test(l)) fence = !fence; return was || /^[ \t]*(```|~~~)/.test(l); });
  const start = lines.findIndex((l, i) => !inFence[i] && blockStart(label).test(l));
  if (start < 0) return '';
  const end = lines.findIndex((l, i) => i > start && !inFence[i] && (/^##[ \t]+/.test(l) || anyBlockStart(l)));
  const inline = lines[start].match(blockStart(label))[1].trim();
  return [...(inline ? [inline] : []), ...lines.slice(start + 1, end < 0 ? lines.length : end)].join('\n');
}

// The steps of a plan (`## Actions`, or the `Việc sẽ làm:` block), its checks (`## Done when`, or
// `Rủi ro và cách chặn:`, which also is its test strategy) and the text naming its directories
// (`## Files and repos`, or the `Thư mục:` lines): one reading for every hook.
function planSteps(text) { const b = bodyOf(text); return isStaged(b) ? planBlock(b, 'Việc sẽ làm') : sectionBody(b, 'Actions'); }
function planChecks(text) { const b = bodyOf(text); return isStaged(b) ? planBlock(b, 'Rủi ro và cách chặn') : sectionBody(b, 'Done when'); }
function planTests(text) { const b = bodyOf(text); return isStaged(b) ? planBlock(b, 'Rủi ro và cách chặn') : sectionBody(b, 'Test strategy'); }
function planDirsText(text) {
  const b = bodyOf(text);
  if (!isStaged(b)) return sectionBody(b, 'Files and repos');
  // Each `Thư mục:` line (bold label allowed) with the indented lines under it.
  const out = [];
  let open = false;
  for (const l of b.split('\n')) {
    if (/^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?Thư mục(?::\*\*|\*\*:|:)/.test(l)) { out.push(l); open = true; continue; }
    if (open && /^[ \t]{2,}\S/.test(l)) { out.push(l); continue; }
    open = false;
  }
  return out.join('\n');
}

// Lines inside a level-2 heading (`## <heading>`) up to the next `## ` heading, or ''.
function sectionBody(body, heading) {
  const lines = body.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^##[ \\t]+${esc(heading)}[ \\t]*$`).test(l));
  if (start < 0) return '';
  const end = lines.findIndex((l, i) => i > start && /^##[ \t]+/.test(l));
  return lines.slice(start + 1, end < 0 ? lines.length : end).join('\n');
}

// The items of a section: each `- ` line with the indented lines under it, as one string.
function items(section) {
  const out = [];
  for (const line of section.split('\n')) {
    if (/^[-*][ \t]+/.test(line)) out.push(line);
    else if (out.length && /^[ \t]+\S/.test(line)) out[out.length - 1] += `\n${line}`;
  }
  return out;
}
// A Prerequisites line's `→` carries the check's result: one without it is a point still unchecked.
const LINE_FIELDS = { Prerequisites: ['kiểm:', '→', 'sẵn:'], 'Done when': ['tầng:', 'ai kiểm:'] };
const DONE_MARK = /→\s*(?:đạt|bạn ok)\s*:/;

// The Done when items of a plan with no result yet (`→ đạt:` evidence, or `→ bạn ok:` the user's words).
function doneGap(text) {
  return items(planChecks(text)).filter((it) => !DONE_MARK.test(it))
    .map((it) => it.replace(/^[-*][ \t]+/, '').split('\n')[0].slice(0, 80));
}

// What a plan lacks: `## <heading>` for each missing heading, `<label>:` for each empty field.
function lintPlan(text) {
  const body = bodyOf(text);
  if (isStaged(body)) return lintStaged(body);
  const have = new Set([...body.matchAll(/^##[ \t]+(.+?)[ \t]*$/gm)].map((m) => m[1]));
  const missing = PLAN_HEADINGS.filter((h) => !have.has(h)).map((h) => `## ${h}`);
  for (const f of PLAN_FIELDS) if (!fieldValue(body, f)) missing.push(`${f}:`);
  const output = sectionBody(body, 'Hợp đồng đầu ra');
  if (output.trim() && !/không đổi hợp đồng/i.test(output) && !fieldValue(output, 'Phạm vi dòng')) {
    missing.push('Phạm vi dòng:');
  }
  // Each Prerequisites line says how it is checked and when it is ready; each Done when line, at which
  // layer and who checks it (templates/plan.md).
  for (const [heading, fields] of Object.entries(LINE_FIELDS)) {
    const bad = items(sectionBody(body, heading)).filter((it) => fields.some((x) => !it.includes(x)));
    if (bad.length) missing.push(`${fields.join(' ')} on ${bad.length} ${heading} line(s)`);
  }
  return missing;
}

// What a three-part plan lacks: each part, each block, each field, and the labels each block's lines carry.
function lintStaged(body) {
  const have = new Set([...body.matchAll(/^##[ \t]+(.+?)[ \t]*$/gm)].map((m) => m[1]));
  const missing = STAGED_PARTS.filter((h) => !have.has(h)).map((h) => `## ${h}`);
  for (const [label, fields] of Object.entries(STAGED_BLOCKS)) {
    const block = planBlock(body, label);
    if (!body.split('\n').some((l) => blockStart(label).test(l))) { missing.push(`${label}:`); continue; }
    // A block a small task does not use holds `skip: <reason>`: no labels asked of it.
    // Text on the label's own line counts as the block's first line.
    const lines = block.split('\n');
    if (lines[0] && !/^[ \t]*(?:[-*]|\d+[.)])[ \t]+/.test(lines[0]) && body.split('\n').some((l) => (blockStart(label).exec(l) || [])[1])) lines[0] = `- ${lines[0]}`;
    const listedBlock = lines.join('\n');
    const bad = items(listedBlock.replace(/^(\d+)[.)][ \t]+/gm, '- ')).filter((it) => !/^[-*][ \t]+skip:/.test(it) && fields.some((x) => !it.includes(x)));
    if (fields.length && bad.length) missing.push(`${fields.join(' ')} on ${bad.length} ${label} line(s)`);
    // A block that asks labels of its lines needs at least one line; the steps block, at least one step.
    const listed = items((label === 'Việc sẽ làm' ? block : listedBlock).replace(/^(\d+)[.)][ \t]+/gm, '- '));
    if ((fields.length || label === 'Việc sẽ làm') && !listed.length) missing.push(`a line under ${label}:`);
  }
  for (const f of STAGED_FIELDS) if (!fieldValue(body, f)) missing.push(`${f}:`);
  const output = fieldValue(body, 'Hợp đồng đầu ra') || '';
  if (output && !/không đổi hợp đồng/i.test(output) && !fieldValue(body, 'Phạm vi dòng')) missing.push('Phạm vi dòng:');
  return missing;
}

// What a worker spec lacks: `<label>:` for each field absent or empty.
function lintSpec(text) {
  return SPEC_FIELDS.filter((f) => !fieldValue(text, f)).map((f) => `${f}:`);
}

// The pstack files the plan's `Playbook:` and `Nguyên tắc:` name in backticks (`bug-fix`,
// `principle-fix-root-causes`); `skip: …` and plain words name none.
function methodNames(text) {
  const body = bodyOf(text);
  const names = [];
  for (const f of ['Playbook', 'Nguyên tắc']) {
    const v = fieldValue(body, f) || '';
    if (/^skip:/i.test(v)) continue;
    for (const m of v.matchAll(/`([a-z0-9][a-z0-9-]*)`/g)) names.push(m[1]);
  }
  return [...new Set(names)];
}

// The pstack names ntv-autopilot method.md has a row for (every backticked name in a row's first cell,
// the same reading as tools/pstack-map.cjs mapNames), or null when unreadable: a backticked code name on a `Nguyên tắc:`
// line (`retry-count`) is no pstack file.
function knownMethodNames(methodPath) {
  try {
    const names = [];
    for (const m of fs.readFileSync(methodPath, 'utf8').matchAll(/^\|([^|\n]*)\|/gm)) for (const n of m[1].matchAll(/`([a-z0-9-]+)`/g)) names.push(n[1]);
    return new Set(names);
  } catch (_) { return null; }
}

// The names among `names` the session never opened: a skill read as `<name>/SKILL.md`, a playbook as
// `playbooks/<name>.md`, with Read or with a shell read (`cat`, `sed -n`, `head` through Bash or
// PowerShell, which auto mode allows). [] when the transcript cannot be read (fail-open).
const READER = /^\s*(?:\w+=\S*\s+)*(?:cat|sed|head|tail|less|more|bat|awk|nl|Get-Content|gc|type)\b/i;
function unreadMethod(names, transcriptPath) {
  if (!names.length || !transcriptPath) return [];
  let text;
  try { text = fs.readFileSync(transcriptPath, 'utf8'); } catch (_) { return []; }
  const read = new Set();
  for (const line of text.split('\n')) {
    if (!/"(?:Read|Bash|PowerShell)"/.test(line)) continue;
    let rec;
    try { rec = JSON.parse(line); } catch (_) { continue; }
    for (const b of rec?.message?.content || []) {
      if (b?.type !== 'tool_use') continue;
      if (b.name === 'Read' && b.input?.file_path) read.add(String(b.input.file_path).replace(/\\/g, '/'));
      if ((b.name === 'Bash' || b.name === 'PowerShell') && b.input?.command) {
        // A reader's file (cat, sed, head, Get-Content …), quotes dropped; `ls`, `wc` or `grep` on it is no read.
        for (const part of String(b.input.command).replace(/\\/g, '/').split(/[;|&\n]+/)) {
          if (!READER.test(part)) continue;
          for (const w of part.split(/[\s'"`()<>]+/)) if (w.endsWith('.md')) read.add(w);
        }
      }
    }
  }
  const opened = (n) => [...read].some((p) => p.endsWith(`/${n}/SKILL.md`) || p.endsWith(`/playbooks/${n}.md`));
  return names.filter((n) => !opened(n));
}

module.exports = { doneGap, PLAN_HEADINGS, PLAN_FIELDS, STAGED_PARTS, BLOCK_LABELS, SPEC_FIELDS, fieldValue, lintPlan, lintSpec, methodNames, knownMethodNames,
  unreadMethod, isStaged, planBlock, planSteps, planChecks, planTests, planDirsText };
