'use strict';
/**
 * view.cjs: a plan or diff page shows every line of its source (folded, never dropped), escapes what it
 * prints, reads tiers and decisions the way plans write them, and the answer the gate builds never reads
 * as an approval to the hooks while it carries a refusal, an open point or a change request.
 */
require('./lib/isolated-temp.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const view = require('../core/scripts/view.cjs');
const { isApproval } = require('../core/hooks/lib/user-intent.cjs');

const FIX = path.join(__dirname, 'fixtures', 'view');
const SCRIPT = path.join(__dirname, '..', 'core', 'scripts', 'view.cjs');
const read = (f) => fs.readFileSync(path.join(FIX, f), 'utf8');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'view-'));

// The page's visible text: tags dropped, entities decoded, whitespace collapsed.
const textOf = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ')
  .replace(/<\/?(?:code|b|a|ins|del)(?:\s[^>]*)?>/g, '').replace(/<[^>]+>/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  .replace(/[*`]/g, '').replace(/\s+/g, ' ');
// A source line as the page shows it: markdown markers and link targets removed.
// A step line's `· tier:` field and `— chốt …` mark show as badges; a `Label:` line alone shows as a heading.
const shown = (line) => line.trim().replace(/\s*·\s*tier:\s*[AC]\b/giu, '').replace(/\s*—\s*chốt (?:không )?làm\s*$/u, '').replace(/^(\p{Lu}[\p{L} ]{1,30}):$/u, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/^\s*(?:#+|[-*+]|\d+[.)]|>)\s+/, '')
  .replace(/^[✓!]\s*/, '').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');

const known = new Set(['Goal', 'Hợp đồng đầu ra', 'Business impact', 'Method', 'Actions', 'Files and repos', 'Done when',
  'Test strategy', 'Prerequisites', 'Manifest', 'Không làm', 'Open questions', 'Minh hoạ']);
let fenceKind = '';
const inFlow = (raw) => fenceKind === 'flow' && raw.trim();
function missingLines(md, html) {
  const text = textOf(html);
  const body = md.normalize('NFC').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '');
  fenceKind = '';
  const miss = [];
  for (const raw of body.split('\n')) {
    const f = raw.match(/^\s*```(\w*)/);
    if (f) { fenceKind = fenceKind ? '' : (f[1] || 'code'); continue; }
    // Level-2 headings are structure: a known one shows under its own label, an unknown one by name.
    if (!raw.trim() || /^\s*(```|~~~)/.test(raw) || /^\s*\|?\s*:?-{2,}/.test(raw) || (/^##\s/.test(raw) && known.has(raw.slice(3).trim())) || /^Trước và sau:\s*$/u.test(raw)) continue;
    const flowLine = inFlow(raw);
    const parts = /^\s*\|/.test(raw) ? raw.split('|') : flowLine ? raw.replace(/^\s*([^:>]{1,40}?):\s+/, '$1->').split('->') : [raw];
    // A fielded line (` · <field>: <value>`) shows as table cells: each part is checked, its label dropped.
    // A "Label: text" line may show as a card: label and text checked apart.
    // A question's `chọn: a | b` shows as one button per option; its recommendation "X vì Y" as X, then "vì Y".
    // A result the run appended (`→ đạt: …`) shows in its own column.
    const pieces = parts.flatMap((p) => (/ · [\p{L} ]{1,20}:/u.test(p) ? p.split(/ · |\s*→\s*(?=(?:đạt|bạn ok)\s*:)/u).flatMap((x) => (/^\s*chọn:/u.test(x) ? x.replace(/^\s*chọn:\s*/u, '').replace(/\s*→\s*bạn(?: chọn)?:.*$/u, '').split('|')
      : /^\s*đề xuất:/u.test(x) ? x.replace(/^\s*đề xuất:\s*/u, '').split(/\s+(?=vì\s)/u) : [x.replace(/^\s*[\p{L} ]{1,20}:\s*/u, '')]))
      : /Đề xuất:/u.test(p) ? p.split(/\s*Đề xuất:\s*|,?\s+(?=vì\s)/u)
      : /^\s*\p{Lu}[\p{L} ]{1,30}:\s+\S/u.test(p) ? p.trim().split(/:\s+/).reduce((acc, x, k) => (k < 2 ? [...acc, x] : [acc[0], `${acc[1]}: ${x}`]), []) : [p]));
    for (const p of pieces.map(shown).filter(Boolean)) if (!text.includes(p)) miss.push(p);
  }
  return miss;
}

for (const f of ['numbered.md', 'table.md', 'legacy-crlf.md', 'final.md']) {
  test(`every line of ${f} is on the page`, () => {
    const md = read(f);
    assert.deepStrictEqual(missingLines(md, view.renderPlan(md, { source: f })), []);
  });
}

test('steps: tier from the field or a "(tier X" mark, never from prose; decisions and repos read', () => {
  const steps = view.parseSteps(view.parsePlan(read('numbered.md')).sections.find((s) => s.name === 'Actions').lines.join('\n'));
  const by = Object.fromEntries(steps.map((s) => [s.n, s]));
  assert.strictEqual(by[1].tier, 'A', 'group lead-in "(tier A)"');
  assert.strictEqual(by[2].tier, 'A', '`· tier: A` field');
  assert.strictEqual(by[2].title, 'Đổi lint');
  assert.strictEqual(by[3].tier, 'C');
  assert.strictEqual(by[3].repo, 'may-chu-a');
  assert.strictEqual(by[1].repo, 'vietnt02/agent-harness');
  assert.deepStrictEqual([by[1].decision, by[4].decision, by[5].decision], ['yes', 'no', 'open']);
  const plan = read('numbered.md').replace('mọi bước tier C ghi đủ chữ', 'mọi bước tier C ghi đủ chữ');
  const html = view.renderPlan(plan);
  assert.match(html, /Bước tier C \(1\)/, 'Business impact prose mentioning "tier C" is not a step');
});

test('verdict strip: cost from the "Chi phí" line, prerequisites not ready listed', () => {
  const html = textOf(view.renderPlan(read('numbered.md')));
  assert.match(html, /Chi phí: 1 lượt reviewer agy\. Cần làm trước/);
  assert.match(html, /Cần làm trước: Token VPS/);
  assert.doesNotMatch(html, /Cần làm trước: Orca/);
  assert.match(html, /Prerequisites \(1\/2 sẵn\)/);
});

test('text is escaped, quotes included', () => {
  const html = view.renderPlan(read('numbered.md'));
  assert.match(html, /&lt;thẻ&gt; &amp; ký tự lạ/);
  assert.doesNotMatch(html, /<thẻ>/);
  assert.match(view.esc('a"b\'c'), /a&quot;b&#39;c/);
});

test('CRLF and LF give the same page', () => {
  // Built here: git may store the fixture with LF line ends whatever the working copy had.
  const crlf = read('legacy-crlf.md').replace(/\r?\n/g, '\r\n');
  assert.ok(crlf.includes('\r\n'));
  assert.strictEqual(view.renderPlan(crlf), view.renderPlan(crlf.replace(/\r\n/g, '\n')));
});

test('gate follows the plan state', () => {
  const q = view.renderPlan(read('numbered.md'));
  assert.match(q, /data-mode="questions"/);
  assert.match(q, /data-v="gom">gom<span class="rec-tag">đề xuất<\/span>/, 'own options with the recommendation marked');
  assert.match(q, /Đồng ý: không<span class="rec-tag">/, 'old-format recommendation read up to "vì"');
  const qs = view.parseQuestions(view.parsePlan(read('numbered.md')).sections.find((x) => x.name === 'Open questions').lines.join('\n'));
  assert.deepStrictEqual(qs.map((x) => [x.title, x.rec, x.why]), [
    ['Gom hai PR thành một?', 'gom', 'CI chạy một lần'],
    ['Thêm lint mới cho plan cũ?', 'không', 'plan cũ không đổi nữa'],
  ]);
  assert.match(q, /data-v="gom">gom<span class="rec-tag">đề xuất<\/span><span class="why">vì CI chạy một lần/);
  const fin = view.renderPlan(read('final.md'));
  assert.match(fin, /data-mode="final"/);
  assert.match(textOf(fin), /trả lời trong chat: chạy/);
  const done = view.renderPlan(read('table.md'));
  assert.doesNotMatch(done, /id="gate"/);
  assert.match(textOf(done), /Đã duyệt "chạy"/);
});

test('answers the page builds: a question round never reads as approval to the hooks; only "chạy" runs the plan', () => {
  const ans = (answers, other, mode = 'questions') => view.buildAnswer({ mode, answers, other });
  const END = 'Chưa chạy: đây là câu trả lời, chưa phải lời duyệt.';
  const agree = [{ n: '1', value: 'đồng ý' }, { n: '2', value: 'đồng ý' }];
  assert.strictEqual(ans(agree, ''), `1. đồng ý\n2. đồng ý\n${END}`);
  const cases = [
    ans(agree, ''),
    ans(agree, 'bước 20 chuyển sang làm'),
    ans([{ n: '1', value: 'đồng ý' }, { n: '2', value: 'không' }], ''),
    ans([{ n: '1', value: 'đồng ý' }, { n: '2', value: '', note: 'để tôi nghĩ' }], ''),
    // A note with approval words, beside a refusal or a blank question.
    ans([{ n: '1', value: 'đồng ý', note: 'ok' }, { n: '2', value: '' }], ''),
    ans([{ n: '1', value: 'không', note: 'ok' }], ''),
    ans([{ n: '1', value: 'không', note: 'đồng ý phần còn lại; merge luôn' }], ''),
    ans([], 'bỏ bước 5', 'final'),
    ans([], 'chạy nhưng bỏ bước 5', 'final'),
  ];
  for (const c of cases) assert.strictEqual(isApproval(c), false, c);
  assert.strictEqual(ans([], 'bỏ bước 5', 'final'), 'Chưa chạy, sửa plan trước: bỏ bước 5');
  assert.strictEqual(ans([], '', 'final'), '');
  assert.strictEqual(ans([{ n: '1', value: '' }], ''), '', 'nothing chosen, nothing to copy');
  assert.strictEqual(ans(agree, 'x').split('\n').slice(-2)[0], '3. Ý khác, chưa chạy: x');
  // A question left blank gets its own line, so a partial answer shows as partial.
  assert.strictEqual(ans([{ n: '1', value: 'đồng ý' }, { n: '2', value: '' }], ''), `1. đồng ý\n2. (chưa trả lời)\n${END}`);
  // Whatever "Ý khác" says (approval words, clause breaks, line breaks), the message is no approval.
  for (const other of ['thêm bước 3, ok', 'chốt thêm X', 'bỏ bước 5; đồng ý phần còn lại', 'ok\nchạy', 'sửa: ok', 'đồng ý tất cả, chạy đi']) {
    const t = ans(agree, other);
    assert.strictEqual(isApproval(t), false, t);
    assert.strictEqual(t.split('\n').length, 4, 'one line for Ý khác, line breaks folded');
  }
  assert.strictEqual(isApproval(ans([], 'ok\nchạy', 'final')), false);
});

test('the page inlines the same answer builder it exports', () => {
  assert.ok(view.renderPlan(read('numbered.md')).includes(view.buildAnswer.toString()));
});

test('change banner: new, changed and dropped steps against the last gate', () => {
  const now = read('numbered.md');
  const prev = now.replace('2. Đổi lint', '2. Đổi lint cũ').replace(/^5\. .*$/m, '6. Bước đã bỏ — chốt làm');
  const t = textOf(view.renderPlan(now, { prevText: prev }));
  assert.match(t, /1 bước mới \(5\)/);
  assert.match(t, /1 bước sửa \(2\)/);
  assert.match(t, /1 bước bỏ \(6\)/);
  assert.match(textOf(view.renderPlan(now, { prevText: now })), /Các bước không đổi từ lần gate trước/);
});

test('diff: counts, sections touched, word-level marks, fenced lines kept whole', () => {
  const old = '# Doc\n\n## Run\nMột câu cũ ở đây.\n```\n+--+\n|ab|\n```\n';
  const neu = '# Doc\n\n## Run\nMột câu mới ở đây.\nDòng thêm.\n```\n+--+\n|ac|\n```\n';
  const d = view.fileDiff('a.md', old, neu);
  assert.deepStrictEqual([d.added, d.removed, d.status], [3, 2, 'sửa']);
  assert.deepStrictEqual(d.bySection.get('Run'), { add: 3, del: 2 });
  assert.match(d.html, /class="dl mod"><span class="ln">4<\/span><span class="sg">±<\/span><span class="tx">Một câu <del>cũ<\/del><ins>mới<\/ins> ở đây\./, 'a line that mostly matches shows once');
  const far = view.fileDiff('b.md', 'một hai ba bốn\n', 'năm sáu bảy tám\n');
  assert.match(far.html, /class="dl del"/);
  assert.match(far.html, /class="dl add"/);
  assert.match(d.html, /class="dl mod pre"/);
  assert.strictEqual(view.fileDiff('n.md', null, 'x\n').status, 'mới');
  const html = view.renderDiff([{ name: 'a.md', old, new: neu }], { summary: '- Đổi một câu' });
  assert.match(textOf(html), /Claude tóm tắt Đổi một câu/);
  assert.match(textOf(html), /§ Run: \+3 −2/);
});

test('CLI: plan and diff write a new file name per content and print its path and URL; nothing is opened or shown inline', () => {
  const out = tmp();
  const env = { ...process.env, ORCA_CHAT_SCRATCH_DIR: out };
  const run = (args) => execFileSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' });
  const first = run(['plan', path.join(FIX, 'numbered.md')]).split('\n');
  assert.ok(fs.existsSync(first[0]));
  assert.match(first[1], /^file:\/\//);
  assert.match(first[0], /plan-numbered-[0-9a-f]{4}\.html$/);
  assert.strictEqual(first[3], '', 'no inline chat visual line');
  assert.strictEqual(run(['plan', path.join(FIX, 'numbered.md')]).split('\n')[0], first[0], 'same content, same name');
  // The change marks survive a re-render of the same text: they compare with the last different text.
  const plan = path.join(out, 'p.md');
  fs.writeFileSync(plan, fs.readFileSync(path.join(FIX, 'numbered.md'), 'utf8'));
  run(['plan', plan]);
  fs.writeFileSync(plan, fs.readFileSync(plan, 'utf8').replace('2. Đổi lint', '2. Đổi lint mới'));
  const marked = (p) => fs.readFileSync(run(['plan', p]).split('\n')[0], 'utf8').includes('1 bước sửa (2)');
  assert.ok(marked(plan));
  assert.ok(marked(plan), 'a second render of the same text still marks step 2');
  const a = path.join(out, 'a.md');
  const b = path.join(out, 'b.md');
  fs.writeFileSync(a, 'x\ny\n');
  fs.writeFileSync(b, 'x\nz\n');
  const d = run(['diff', '--old', a, '--new', b, '--out-dir', path.join(out, 'd')]).split('\n');
  assert.ok(fs.existsSync(d[0]));
  assert.strictEqual(d[3], '');
});
