/**
 * tests/ntv-structure.test.cjs - the ntv-autopilot lifecycle skill keeps every rule it took over and
 * stays navigable (vietnt02/agent-harness#105):
 * - tools/ledger/ntv-lifecycle.tsv: each line of the merged skills at the base commit is moved (the
 *   same text in its destination), rewritten (the destination holds the new text) or dropped (with a
 *   reason), checked at the commit the move ended (`# verified-at:`); with the base commit in the
 *   clone, every line of those files has its row.
 * - each file of the skill stays within its cap (tools/rules-budget.cjs SKILL_BUDGETS).
 * - every skill-relative path the skill names exists, and a `stages/<f>.md` § N names a heading of f.
 * - no tracked file outside the ledger still names the merged skills or their old reference paths.
 * Runs with `node --test "tests/*.test.cjs"`.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const SKILL = path.join(REPO, 'core', 'skills', 'ntv-autopilot');
const LEDGER = path.join(REPO, 'tools', 'ledger', 'ntv-lifecycle.tsv');
const BASE = 'bf94543';
// Paths as they stood at BASE, before the move to core/.
const BASE_DIRS = ['claude/skills/ntv-orca', 'claude/skills/ntv-autopilot', 'claude/skills/ntv-implement', 'claude/skills/ntv-architect'];

const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const countable = (l) => /[\p{L}\p{N}]/u.test(l);
const git = (...a) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8', maxBuffer: 64 << 20 });
function walk(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
}
function ledgerRows() {
  return read(LEDGER).split('\n').filter((l) => l && !l.startsWith('#')).slice(1).map((l) => {
    const [src, kind, dest, text, note] = l.split('\t');
    return { src, kind, dest, text, note };
  });
}

// The commit the ledger was verified at (its `# verified-at:` line): the move ended there, so later
// edits of the moved text are reviewed as ordinary diffs and never have to touch the ledger.
const VERIFIED_AT = (read(LEDGER).match(/^# verified-at: ([0-9a-f]{7,40})$/m) || [])[1];

test('ledger: every row holds at the commit the move ended', (t) => {
  const rows = ledgerRows();
  assert.ok(rows.length > 700, 'the ledger is not empty');
  let at = null;
  if (VERIFIED_AT) {
    try { git('cat-file', '-e', `${VERIFIED_AT}^{commit}`); at = VERIFIED_AT; } catch (_) { return t.skip(`${VERIFIED_AT} not in this clone`); }
  }
  const cache = new Map();
  const load = (f) => (at ? git('show', `${at}:${f}`).replace(/\r\n/g, '\n') : read(path.join(REPO, f)));
  const lines = (f) => cache.get(f) || cache.set(f, load(f).split('\n')).get(f);
  const broken = [];
  for (const r of rows) {
    if (r.kind === 'moved' && !lines(r.dest).includes(r.text)) broken.push(`${r.src} moved to ${r.dest}, not found there`);
    else if (r.kind === 'rewritten' && !lines(r.dest).includes(r.note)) broken.push(`${r.src} rewritten in ${r.dest}, new text not found`);
    else if (r.kind === 'dropped' && !(r.note || '').trim()) broken.push(`${r.src} dropped with no reason`);
    else if (!['moved', 'rewritten', 'dropped'].includes(r.kind)) broken.push(`${r.src}: unknown kind ${r.kind}`);
  }
  // A line repeated in the source (a heading, a table head) must still be there as many times as rows
  // say it moved to that file: one copy left would hide the loss of the other.
  const want = new Map();
  for (const r of rows.filter((x) => x.kind === 'moved')) {
    const k = `${r.dest}\u0000${r.text}`;
    want.set(k, (want.get(k) || 0) + 1);
  }
  for (const [k, n] of want) {
    const [dest, text] = k.split('\u0000');
    const have = lines(dest).filter((l) => l === text).length;
    if (have < n) broken.push(`${dest}: "${text.slice(0, 60)}" moved there ${n} times, found ${have}`);
  }
  assert.deepEqual(broken, []);
});

test('ledger: every line of the merged skills at the base commit has its row', (t) => {
  try { git('cat-file', '-e', `${BASE}^{commit}`); } catch (_) { return t.skip(`base ${BASE} not in this clone`); }
  const rows = new Map(ledgerRows().map((r) => [r.src, r.text]));
  const missing = [];
  for (const f of git('ls-tree', '-r', '--name-only', BASE, '--', ...BASE_DIRS).trim().split('\n')) {
    git('show', `${BASE}:${f}`).replace(/\r\n/g, '\n').split('\n').forEach((text, i) => {
      if (!countable(text)) return;
      const key = `${f}:${i + 1}`;
      if (rows.get(key) !== text.replace(/\t/g, ' ')) missing.push(key);
    });
  }
  assert.deepEqual(missing, []);
});

test('skill caps: each file of ntv-autopilot fits; over its cap, or a new file over the default, fails', () => {
  const budget = require('../tools/rules-budget.cjs');
  assert.deepEqual(budget.overSkillBudget(path.join(REPO, 'core')), [], 'this checkout fits');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-budget-'));
  try {
    const s = path.join(dir, 'skills', 'ntv-autopilot', 'stages');
    fs.mkdirSync(s, { recursive: true });
    fs.writeFileSync(path.join(s, 'ship.md'), 'x'.repeat(budget.SKILL_BUDGETS['stages/ship.md']));
    assert.deepEqual(budget.overSkillBudget(dir), [], 'at the cap passes');
    fs.writeFileSync(path.join(s, 'ship.md'), 'x'.repeat(budget.SKILL_BUDGETS['stages/ship.md'] + 1));
    fs.writeFileSync(path.join(s, 'new.md'), 'x'.repeat(budget.NEW_SKILL_FILE_CHARS + 1));
    assert.deepEqual(budget.overSkillBudget(dir), [
      `skills/ntv-autopilot/stages/new.md ${budget.NEW_SKILL_FILE_CHARS + 1}/${budget.NEW_SKILL_FILE_CHARS}`,
      `skills/ntv-autopilot/stages/ship.md ${budget.SKILL_BUDGETS['stages/ship.md'] + 1}/${budget.SKILL_BUDGETS['stages/ship.md']}`,
    ]);
    // A template an agent reads as HTML is capped too.
    const t = path.join(dir, 'skills', 'ntv-autopilot', 'templates');
    fs.mkdirSync(t, { recursive: true });
    fs.writeFileSync(path.join(t, 'plan.html'), 'x'.repeat(budget.SKILL_BUDGETS['templates/plan.html'] + 1));
    assert.ok(budget.overSkillBudget(dir).includes(`skills/ntv-autopilot/templates/plan.html ${budget.SKILL_BUDGETS['templates/plan.html'] + 1}/${budget.SKILL_BUDGETS['templates/plan.html']}`));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('references: every path the skill names exists, and every `stages/<f>.md` § N is a heading of f', () => {
  const bad = [];
  // The skill's own files, and the /ntv-architect stub that opens its stage files.
  const files = [...walk(SKILL).filter((p) => p.endsWith('.md')), path.join(REPO, 'core', 'skills', 'ntv-architect', 'SKILL.md')];
  for (const f of files) {
    const rel = path.relative(SKILL, f).split(path.sep).join('/');
    const text = read(f);
    for (const m of text.matchAll(/`((?:stages|adapters|modes)\/[^`\s]+\.md|lessons\.md)`/g)) {
      if (m[1].includes('<')) continue;
      if (!fs.existsSync(path.join(SKILL, m[1]))) bad.push(`${rel}: ${m[1]} does not exist`);
    }
    for (const m of text.matchAll(/`stages\/([a-z]+)\.md` § (\d+)/g)) {
      const target = path.join(SKILL, 'stages', `${m[1]}.md`);
      if (fs.existsSync(target) && !new RegExp(`^## ${m[2]}\\.`, 'm').test(read(target))) bad.push(`${rel}: stages/${m[1]}.md has no § ${m[2]}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('references: no tracked file outside the ledger names the merged skills or their old paths', () => {
  const OLD = /ntv-orca|ntv-implement|references\/(?:orca|lessons|antigravity)\.md|references\/models\//;
  const hits = git('ls-files').trim().split('\n')
    .filter((f) => !f.startsWith('tools/ledger/') && f !== 'tests/ntv-structure.test.cjs')
    .filter((f) => { try { return OLD.test(read(path.join(REPO, f))); } catch (_) { return false; } });
  assert.deepEqual(hits, []);
});
