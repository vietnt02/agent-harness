#!/usr/bin/env node
'use strict';

/**
 * kit-parity.cjs - on a machine with AgentKit: do the harness's own guards still decide like AgentKit's,
 * and did AgentKit's guard code change since it was last compared?
 *   node tools/kit-parity.cjs            report; exit 1 on a differing call or changed kit code
 *   node tools/kit-parity.cjs --accept   after porting what changed: record the kit code as compared
 * 1. Runs every call of tests/guard-cases.cjs through both (privacy, scout, secret keywords) and prints
 *    each call the two decide differently.
 * 2. Compares AgentKit's guard files with the copy taken at the last `--accept`
 *    (`~/.claude/state/kit-parity/`, outside the repo) and prints a diff of each file that changed.
 * Without AgentKit it says so and exits 0. `HOME` decides where the kit and the copy are read.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const repo = path.join(__dirname, '..');
const home = os.homedir();
const kitHooks = path.join(home, '.claude', 'hooks');
const KIT_FILES = [
  'lib/privacy-checker.cjs', 'lib/scout-checker.cjs', 'lib/secret-keywords.cjs', 'lib/command-wrappers.cjs',
  'scout-block/pattern-matcher.cjs', 'scout-block/path-extractor.cjs', 'scout-block/broad-pattern-detector.cjs',
];
const snapDir = path.join(home, '.claude', 'state', 'kit-parity');

// A kit library: { lib } when it loads, { missing } when the file is absent, { error } when it is there
// but does not load (an `ak update` that renamed what it requires).
function load(file) {
  if (!fs.existsSync(file)) return { missing: true };
  try { return { lib: require(file) }; } catch (e) { return { error: e.message.split('\n')[0] }; }
}

function main(argv) {
  const loaded = {
    privacy: load(path.join(kitHooks, 'lib', 'privacy-checker.cjs')),
    scout: load(path.join(kitHooks, 'lib', 'scout-checker.cjs')),
    keywords: load(path.join(kitHooks, 'lib', 'secret-keywords.cjs')),
  };
  if (Object.values(loaded).every((l) => l.missing) && !fs.existsSync(snapDir)) {
    console.log('kit-parity: không có AgentKit trên máy này, không có gì để so.');
    return 0;
  }
  let problems = 0;
  for (const [name, l] of Object.entries(loaded)) {
    if (l.lib) continue;
    problems++;
    console.log(`KHÔNG NẠP ĐƯỢC thư viện ${name} của kit (${l.missing ? 'không còn file' : l.error}): phần so ${name} bị bỏ qua.`);
  }
  const kitPrivacy = loaded.privacy.lib;
  const kitScout = loaded.scout.lib;
  const kitKeywords = loaded.keywords.lib;
  const own = {
    privacy: require(path.join(repo, 'claude', 'hooks', 'lib', 'secret-paths.cjs')),
    scout: require(path.join(repo, 'claude', 'hooks', 'lib', 'scout-paths.cjs')),
    keywords: require(path.join(repo, 'claude', 'hooks', 'lib', 'secret-mentions.cjs')),
  };
  const cases = require(path.join(repo, 'tests', 'guard-cases.cjs'));

  if (argv.includes('--accept')) {
    fs.rmSync(snapDir, { recursive: true, force: true });
    fs.mkdirSync(snapDir, { recursive: true });
    for (const rel of KIT_FILES) {
      const src = path.join(kitHooks, rel);
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(path.join(snapDir, rel)), { recursive: true });
        fs.copyFileSync(src, path.join(snapDir, rel));
      }
    }
    console.log(`kit-parity: đã ghi code kit hiện tại làm mốc (${snapDir}).`);
    return 0;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-parity-'));
  const optionsFor = (ckignore) => {
    const dir = fs.mkdtempSync(path.join(tmp, 'c-'));
    if (ckignore) fs.writeFileSync(path.join(dir, '.ckignore'), ckignore);
    return { claudeDir: dir, ckignorePath: path.join(dir, '.ckignore'), cwd: tmp, projectConfigDirName: '.claude', checkBroadPatterns: true };
  };
  const verdict = (r) => (r && r.blocked && !r.isAllowedCommand ? 'block' : 'allow');

  if (kitPrivacy) {
    for (const [tool, input] of cases.privacy) {
      const kit = verdict(kitPrivacy.checkPrivacy({ toolName: tool, toolInput: input, options: { cwd: tmp } }));
      const mine = verdict(own.privacy.checkPrivacy({ toolName: tool, toolInput: input }));
      if (kit !== mine) { problems++; console.log(`LỆCH privacy ${tool} ${JSON.stringify(input)}: kit=${kit} harness=${mine}`); }
    }
  }
  if (kitScout) {
    for (const [tool, input, , ckignore] of cases.scout) {
      const options = optionsFor(ckignore);
      const kit = verdict(kitScout.checkScoutBlock({ toolName: tool, toolInput: input, options }));
      const mine = verdict(own.scout.checkScoutBlock({ toolName: tool, toolInput: input, options }));
      if (kit !== mine) { problems++; console.log(`LỆCH scout ${tool} ${JSON.stringify(input)}${ckignore ? ' (ckignore Mac)' : ''}: kit=${kit} harness=${mine}`); }
    }
  }
  if (kitKeywords) {
    for (const [text] of cases.keywords) {
      const kit = kitKeywords.containsSecretKeyword(text);
      const mine = own.keywords.containsSecretKeyword(text);
      if (kit !== mine) { problems++; console.log(`LỆCH keywords ${JSON.stringify(text)}: kit=${kit} harness=${mine}`); }
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });

  if (!fs.existsSync(snapDir)) {
    problems++;
    console.log('kit-parity: chưa có mốc code kit; sau khi đối chiếu xong chạy lại với --accept.');
  } else {
    for (const rel of KIT_FILES) {
      const now = path.join(kitHooks, rel);
      const was = path.join(snapDir, rel);
      const a = fs.existsSync(was) ? fs.readFileSync(was, 'utf8') : null;
      const b = fs.existsSync(now) ? fs.readFileSync(now, 'utf8') : null;
      if (a === b) continue;
      problems++;
      console.log(`ĐỔI ${rel}:`);
      const diff = spawnSync('git', ['diff', '--no-index', '--no-color', a == null ? '/dev/null' : was, b == null ? '/dev/null' : now], { encoding: 'utf8' });
      process.stdout.write(diff.stdout || '(không đọc được diff)\n');
    }
  }
  console.log(problems ? `kit-parity: ${problems} chỗ cần xem.` : 'kit-parity: khớp, code kit không đổi từ mốc.');
  return problems ? 1 : 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { main, KIT_FILES };
