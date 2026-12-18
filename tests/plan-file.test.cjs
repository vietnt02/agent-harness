'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readPlan } = require('../core/hooks/lib/plan-file.cjs');
const { approvedPlan, approvedPlans, sessionPlans } = require('../core/hooks/lib/approved-plan.cjs');

test('readPlan extracts front matter, data-tier=C, data-force-push, and blockquote data-send', () => {
  const html = `\uFEFF<!--\r
---\r
status: approved\r
session: sess-123\r
approved: "chốt" 2026-12-19 01:00 UTC+7\r
---\r
-->
<!doctype html>
<html>
<head><title>Plan</title></head>
<body>
  <div data-tier="A">Bước thường, không lấy</div>
  <div data-tier="C">Xoá bảng cũ <b>analytics_tmp</b> &amp; chạy backfill</div>
  <section data-tier="c"><p>Gửi email thông báo</p></section>
  <button data-force-push="feat/rebase-one">Force</button>
  <span data-force-push="feat/a, feat/b">Multi</span>
  <blockquote data-send="Lark oc_1">Báo cáo hôm nay:<br>Đã xong 100% &lt;test&gt;</blockquote>
  <blockquote data-send="mail:team@example.com">Chào team,\nDeploy xong.</blockquote>
  <blockquote>Quote thường không có data-send</blockquote>
</body>
</html>`;

  const p = readPlan(html);
  assert.deepEqual(p.front, {
    status: 'approved',
    session: 'sess-123',
    approved: '"chốt" 2026-12-19 01:00 UTC+7',
  });
  assert.deepEqual(p.tierC, ['Xoá bảng cũ analytics_tmp & chạy backfill', 'Gửi email thông báo']);
  assert.deepEqual(p.forcePush, ['feat/rebase-one', 'feat/a', 'feat/b']);
  assert.deepEqual(p.sends, [
    { to: 'Lark oc_1', text: 'Báo cáo hôm nay:\nĐã xong 100% <test>' },
    { to: 'mail:team@example.com', text: 'Chào team,\nDeploy xong.' },
  ]);
});

test('readPlan ignores script, style, comments, svg, textarea, template, and prose labels', () => {
  const html = `<!--
---
status: approved
session: s1
---
-->
<head>
  <script>var x = '<div data-tier="C">fake script</div><span data-force-push="main"></span><blockquote data-send="x">fake</blockquote>';</script>
  <style>.x::after { content: '<div data-tier="C">fake style</div>'; }</style>
</head>
<body>
  <!-- <div data-tier="C">fake comment</div> <span data-force-push="main"></span> <blockquote data-send="x">fake</blockquote> -->
  <script>const y = '<blockquote data-send="evil">spoof</blockquote>';</script>
  <textarea><div data-tier="C">fake textarea</div></textarea>
  <template><div data-force-push="evil"></div></template>
  <svg><text data-tier="C">fake svg</text></svg>
  <h2>Việc sẽ làm</h2>
  <p>force push: main</p>
  <p>&gt; tin nhắn không có tag data-send</p>
  <div data-tier="C">Bước thật</div>
</body>`;

  const p = readPlan(html);
  assert.deepEqual(p.tierC, ['Bước thật']);
  assert.deepEqual(p.forcePush, []);
  assert.deepEqual(p.sends, []);
});

test('approvedPlans matches exact session and status in .html only, ignoring .md and prefix collisions', () => {
  const origHome = process.env.HOME;
  const origUser = process.env.USERPROFILE;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-test-'));
  try {
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    const cwd = '/fake/project';
    const slug = cwd.replace(/[^A-Za-z0-9]/g, '-');
    const dir = path.join(home, '.claude', 'plans', slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ok.html'),
      '<!--\n---\nstatus: approved\nsession: s1\n---\n-->\n<div data-force-push="feat/ok"></div>');
    fs.writeFileSync(path.join(dir, 'prefix.html'),
      '<!--\n---\nstatus: approved\nsession: s10\n---\n-->\n<div data-force-push="feat/wrong"></div>');
    fs.writeFileSync(path.join(dir, 'draft.html'),
      '<!--\n---\nstatus: draft\nsession: s1\n---\n-->\n<div data-force-push="feat/draft"></div>');
    fs.writeFileSync(path.join(dir, 'legacy.md'),
      '---\nstatus: approved\nsession: s1\n---\n## Actions\n- force push: feat/md\n');

    // Clear module cache so os.homedir() picks up new HOME on macOS/Linux.
    delete require.cache[require.resolve('../core/hooks/lib/approved-plan.cjs')];
    const fresh = require('../core/hooks/lib/approved-plan.cjs');

    assert.equal(fresh.approvedPlan('s1', cwd, ''), true);
    const plans = fresh.approvedPlans('s1', cwd, '');
    assert.equal(plans.length, 1);
    assert.deepEqual(plans[0].forcePush, ['feat/ok']);
    assert.equal(fresh.sessionPlans('s1', cwd, '', 'draft').length, 1);
    assert.equal(fresh.approvedPlan('s999', cwd, ''), false);
  } finally {
    process.env.HOME = origHome;
    process.env.USERPROFILE = origUser;
    fs.rmSync(home, { recursive: true, force: true });
    assert.equal(typeof approvedPlan, 'function');
    assert.equal(typeof approvedPlans, 'function');
    assert.equal(typeof sessionPlans, 'function');
  }
});
