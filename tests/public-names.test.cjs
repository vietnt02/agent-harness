/**
 * Mục đích: Repo này public; không file nào được mang tên nội bộ (công ty, khách, dự án, người) mà user liệt kê
 * ở `~/.claude/knowledge/public-denylist.txt` (mỗi dòng một tên, khớp nguyên từ, không phân biệt hoa thường).
 * Giả định: Danh sách chỉ nằm trên máy của user; CI không có nó nên bỏ qua test này.
 * Gỡ khi: Repo không còn public.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const DENYLIST = path.join(os.homedir(), '.claude', 'knowledge', 'public-denylist.txt');

test('no tracked or new file names what the local denylist holds', { skip: !fs.existsSync(DENYLIST) && 'no local denylist' }, () => {
  const names = fs.readFileSync(DENYLIST, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  // `-` and `_` split words, so `name-api` and `name_db` still hit.
  const words = names.map((n) => new RegExp(`(?<![\\p{L}\\d])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\d])`, 'iu'));
  const list = (...args) => execFileSync('git', ['-C', REPO, 'ls-files', '-z', ...args], { encoding: 'utf8' }).split('\0').filter(Boolean);
  // New files too (untracked, not ignored), so the run before the first commit sees them.
  const hits = [];
  const shown = (rel) => words.reduce((s, w) => s.replace(new RegExp(w, 'giu'), '***'), rel);
  for (const rel of [...list(), ...list('--others', '--exclude-standard')]) {
    if (words.some((w) => w.test(rel))) hits.push(`${shown(rel)} (path)`);
    let text;
    try { text = fs.readFileSync(path.join(REPO, rel), 'utf8'); } catch { continue; }
    text.split('\n').forEach((line, i) => { if (words.some((w) => w.test(line))) hits.push(`${shown(rel)}:${i + 1}`); });
  }
  assert.deepEqual(hits, [], `a denylisted name is in these places (names not printed):\n${hits.join('\n')}`);
});
