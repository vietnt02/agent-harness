'use strict';
/**
 * view.cjs: a diff page counts the lines each file and section changed, marks words within a line, and the CLI
 * writes a new file name per content without opening it. A plan is no longer rendered here (it is its own HTML).
 */
require('./lib/isolated-temp.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const view = require('../core/scripts/view.cjs');

const SCRIPT = path.join(__dirname, '..', 'core', 'scripts', 'view.cjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'view-'));

// The page's visible text: tags dropped, entities decoded, whitespace collapsed.
const textOf = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ')
  .replace(/<\/?(?:code|b|a|ins|del)(?:\s[^>]*)?>/g, '').replace(/<[^>]+>/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  .replace(/[*`]/g, '').replace(/\s+/g, ' ');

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

test('CLI: diff writes a new file name per content and prints its path and URL; nothing is opened or shown inline; plan is gone', () => {
  const out = tmp();
  const env = { ...process.env, ORCA_CHAT_SCRATCH_DIR: out };
  const run = (args) => execFileSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' });
  const a = path.join(out, 'a.md');
  const b = path.join(out, 'b.md');
  fs.writeFileSync(a, 'x\ny\n');
  fs.writeFileSync(b, 'x\nz\n');
  const d = run(['diff', '--old', a, '--new', b, '--out-dir', path.join(out, 'd')]).split('\n');
  assert.ok(fs.existsSync(d[0]));
  assert.match(d[1], /^file:\/\//);
  assert.match(d[0], /diff-[0-9a-f]{4}\.html$/);
  assert.strictEqual(d[3], '', 'no inline chat visual line');
  assert.strictEqual(run(['diff', '--old', a, '--new', b, '--out-dir', path.join(out, 'd')]).split('\n')[0], d[0], 'same content, same name');
  assert.throws(() => execFileSync(process.execPath, [SCRIPT, 'plan', a], { env, encoding: 'utf8', stdio: 'pipe' }), 'view plan is no command');
});
