'use strict';
/**
 * The three-part plan layout (templates/plan.md): lint finds each missing part, block and label; every hook
 * reader takes steps, checks, test lines and directories from the new blocks and still from the old headings;
 * the page shows one part at a time with tabs, a before/after table, panels, and locks answers once approved.
 */
require('./lib/isolated-temp.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const lint = require('../core/hooks/lib/artifact-lint.cjs');
const view = require('../core/scripts/view.cjs');
const { testStrategyLines } = require('../core/hooks/merge-test-strategy.cjs');
const { planDirs } = require('../core/hooks/session-end.cjs');
const { planNamesForce } = require('../core/hooks/tier-c-guard.cjs');

const FIX = path.join(__dirname, 'fixtures', 'view');
const STAGED = fs.readFileSync(path.join(FIX, 'staged.md'), 'utf8');
const OLD = fs.readFileSync(path.join(FIX, 'numbered.md'), 'utf8');

test('lint: a complete three-part plan passes; each missing part, block, field or label is named', () => {
  assert.deepStrictEqual(lint.lintPlan(STAGED), []);
  assert.deepStrictEqual(lint.lintPlan(STAGED.replace('## 2. Được mất và cách kiểm', '## 2. Khác')), ['## 2. Được mất và cách kiểm']);
  assert.deepStrictEqual(lint.lintPlan(STAGED.replace('Không làm:\n', '')), ['Không làm:']);
  assert.deepStrictEqual(lint.lintPlan(STAGED.replace('- Giả định: trang sinh từ `.md` không lệch nội dung.\n', '')), ['Giả định:']);
  assert.deepStrictEqual(lint.lintPlan(STAGED.replace(' · tầng: test của repo', '')), ['chặn bằng: tầng: ai kiểm: on 1 Rủi ro và cách chặn line(s)']);
  assert.deepStrictEqual(lint.lintPlan(STAGED.replace(' → running', '')), ['kiểm: → sẵn: on 1 Cần sẵn line(s)']);
  assert.ok(lint.lintPlan(OLD).every((x) => !/Rủi ro|Cần sẵn/.test(x)), 'an old plan is linted by the old headings');
});

test('readers: steps, checks, tests and directories come from the new blocks, and from the old headings', () => {
  assert.match(lint.planSteps(STAGED), /^1\. Thêm trang plan/m);
  assert.doesNotMatch(lint.planSteps(STAGED), /Merge PR/, 'Không làm is not a step');
  assert.match(lint.planSteps(OLD), /rules-budget\.cjs/);
  assert.deepStrictEqual(lint.doneGap(STAGED).length, 2);
  assert.deepStrictEqual(lint.doneGap(STAGED.replace('ai kiểm: Claude', 'ai kiểm: Claude → đạt: CI xanh')).length, 1);
  assert.deepStrictEqual(testStrategyLines([STAGED]).length, 2);
  assert.deepStrictEqual(testStrategyLines([OLD]), ['- Fixture đỏ trước, xanh sau.']);
  assert.deepStrictEqual(planDirs(STAGED), ['/x', '/tmp/demo-repo']);
  assert.strictEqual(planNamesForce(STAGED, ['feat/x']), true, 'force push: label among the steps');
  assert.strictEqual(planNamesForce(STAGED.replace('· force push: feat/x ', ''), ['feat/x']), false);
});

test('blocks: only the layout\'s labels open a block; a lead-in or sub-label line stays inside it', () => {
  const lead = STAGED.replace('Repo `vietnt02/agent-harness`, một PR (tier A):', 'Trong repo chính:')
    .replace('- Trang sai trên máy bạn', 'Phần dữ liệu:\n- Trang sai trên máy bạn');
  assert.match(lint.planSteps(lead), /^2\. Ép đẩy/m, 'steps after a plain lead-in are still steps');
  assert.strictEqual(planNamesForce(lead, ['feat/x']), true, 'force push: after a lead-in is still seen');
  assert.strictEqual(lint.doneGap(lead).length, 2, 'a sub-label inside the checks hides no unchecked line');
  assert.deepStrictEqual(lint.lintPlan(lead), []);
  assert.deepStrictEqual(lint.lintPlan(STAGED.replace('Không làm:\n- Merge PR (bạn: "chưa merge").', 'Không làm: không có')), [], 'a label with its text on the same line');
  assert.deepStrictEqual(lint.lintPlan(STAGED.replace('- Đọc plan · trước: file dài · sau: trang ba phần', '- skip: việc nhỏ')), [], 'a block a small task skips');
  assert.deepStrictEqual(lint.lintPlan(STAGED.replace('Cần sẵn:\n- Orca chạy', 'Cần sẵn: Orca chạy')), [], 'a fielded line on the label line counts');
  assert.deepStrictEqual(lint.lintPlan(STAGED.replace('Cần sẵn:\n- Orca chạy · kiểm: `orca status` → running · sẵn: có\n- Token VPS · kiểm: `ls ~/.ssh` → thiếu · sẵn: trước duyệt', 'Cần sẵn: skip: việc nhỏ')), [], 'skip on the label line');
  assert.deepStrictEqual(lint.lintPlan(STAGED.replace('Cần sẵn:', '**Cần sẵn:**')), [], 'a bold label opens its block');
  assert.match(view.renderPlan(lead), /Trong repo chính:/, 'the page shows the lead-in as text');
});

test('edge cases: empty blocks, a declined force push, folders written bold or as a sub-list, labels inside code', () => {
  assert.deepStrictEqual(lint.lintPlan(STAGED.replace(/Rủi ro và cách chặn:\n(- .*\n)+/, 'Rủi ro và cách chặn:\n')), ['a line under Rủi ro và cách chặn:']);
  assert.ok(lint.lintPlan(STAGED.replace(/Việc sẽ làm:\n[\s\S]*?(?=Không làm:)/, 'Việc sẽ làm:\n')).includes('a line under Việc sẽ làm:'));
  assert.strictEqual(planNamesForce(STAGED.replace('tier: C — chốt làm', 'tier: C — chốt không làm'), ['feat/x']), false, 'a step decided not done opens no force push');
  const dirs = (t) => planDirs(t).slice(1);
  assert.deepStrictEqual(dirs(STAGED.replace('- Thư mục: `/tmp/demo-repo`', '- **Thư mục:** `/tmp/a`')), ['/tmp/a']);
  assert.deepStrictEqual(dirs(STAGED.replace('- Thư mục: `/tmp/demo-repo`', '- Thư mục:\n  - `/tmp/a`\n  - `/tmp/b`')), ['/tmp/a', '/tmp/b']);
  const fenced = STAGED.replace('   `core/scripts/view.cjs`', '   ```\n   Không làm:\n   ```');
  assert.match(lint.planSteps(fenced), /^2\. Ép đẩy/m, 'a label inside a code block does not end the steps');
  assert.match(textOf(view.renderPlan(fenced)), /Bước tier C \(1\)/, 'the page keeps the step after the code block too');
  assert.deepStrictEqual(dirs(STAGED.replace('- Thư mục: `/tmp/demo-repo`', '- **Thư mục**: `/tmp/a`')), ['/tmp/a']);
  const indented = STAGED.replace('2. Ép đẩy nhánh thử `feat/x` · force push: feat/x · tier: C — chốt làm', '2. Ép đẩy nhánh thử · tier: C — chốt không làm\n   force push: feat/x');
  assert.strictEqual(planNamesForce(indented, ['feat/x']), false, 'a declined step opens no force push on its indented lines');
});

const textOf = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('page: tabs per part, before/after table, steps with their repo, panels, a question round', () => {
  const html = view.renderPlan(STAGED);
  assert.deepStrictEqual([...html.matchAll(/<button type="button" data-i="\d"[^>]*>([^<]+)<\/button>/g)].map((m) => m[1]),
    ['1. Làm gì', '2. Được mất và cách kiểm', '3. Cần bạn quyết']);
  assert.match(html, /<div class="before">file dài<\/div>/);
  assert.match(html, /<div class="after">trang ba phần<\/div>/);
  assert.match(html, /<div class="panel"><h3>Rủi ro và cách chặn<\/h3>/);
  assert.match(html, /<div class="panel tech-box"><h3>Kỹ thuật<\/h3>/);
  assert.match(textOf(html), /Bước tier C \(1\): 2\. Ép đẩy nhánh thử feat\/x/);
  assert.match(textOf(html), /Cần làm trước: Token VPS/);
  assert.match(html, /data-mode="questions"/);
  assert.doesNotMatch(html, /class="card tone-blue"/, 'the cost card is not repeated under the strip');
  const checked = view.renderPlan(STAGED.replace('ai kiểm: Claude', 'ai kiểm: Claude → đạt: CI xanh'));
  assert.match(checked, /<td data-label="Ai kiểm"><span class="badge b-A">Claude<\/span><\/td>/, 'who checks stays a short badge');
  assert.match(checked, /<td data-label="Kết quả"><span class="badge b-yes">✓ đạt<\/span> CI xanh<\/td>/, 'the result has its own column');
});

test('page: an approved plan locks its answers; answered on a draft shows them locked above the final gate', () => {
  const answered = STAGED.replace('· chọn: gom | tách', '· chọn: gom | tách → bạn: tách, CI riêng');
  const approved = answered.replace('status: draft', 'status: approved\napproved: "chạy" 2026-12-18 14:00 UTC+7');
  const a = view.renderPlan(approved);
  assert.doesNotMatch(a, /id="gate"/);
  assert.match(a, /🔒 Đã duyệt lúc 2026-12-18 14:00/);
  assert.match(a, /<div class="opt on">tách/);
  assert.match(a, /<div class="opt off">gom/);
  assert.match(textOf(a), /Ghi chú của bạn: CI riêng/);
  // Nothing of part 3 is lost once locked: its note lines, a question's detail lines, an answer that is no option.
  const rich = approved.replace('## 3. Cần bạn quyết\n', '## 3. Cần bạn quyết\nGhi chú trước câu hỏi.\n')
    .replace('→ bạn: tách, CI riêng', '→ bạn: tách, CI riêng\n   Dòng chi tiết dưới câu hỏi.')
    + '2. Đặt tên nhánh? · đề xuất: feat/x vì ngắn · chọn: feat/x | feat/y → bạn: fix/z\n';
  const t = textOf(view.renderPlan(rich));
  assert.match(t, /Ghi chú trước câu hỏi/);
  assert.match(t, /Dòng chi tiết dưới câu hỏi/);
  assert.match(t, /Câu trả lời của bạn: fix\/z/);
  const d = view.renderPlan(answered);
  assert.match(d, /data-mode="final"/);
  assert.match(d, /<div class="opts locked">/);
});
