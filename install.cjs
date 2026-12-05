#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const child_process = require('child_process');
const { getNodeBin } = require('./tools/node-bin.cjs');

function usage() {
  console.log(`Cách dùng: ${path.basename(process.argv[1] || 'install.cjs')} [--home <dir>] [--dry-run]`);
  console.log('  --home <dir>   Chỉ định thư mục home (mặc định: $HOME)');
  console.log('  --dry-run      Chỉ in các thao tác sẽ thực hiện, không thay đổi gì');
  process.exit(0);
}

function parseArgs() {
  const args = process.argv.slice(2);
  let homeDir = '';
  let nodeBin = getNodeBin();
  let dryRun = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--home') {
      if (i + 1 >= args.length) {
        console.error('Lỗi: --home cần một tham số đường dẫn.');
        process.exit(1);
      }
      homeDir = args[++i];
    } else if (arg.startsWith('--home=')) {
      homeDir = arg.slice(7);
    } else if (arg === '--node') {
      if (i + 1 >= args.length) {
        console.error('Lỗi: --node cần một tham số đường dẫn.');
        process.exit(1);
      }
      nodeBin = args[++i];
    } else if (arg.startsWith('--node=')) {
      nodeBin = arg.slice(7);
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '-h' || arg === '--help') {
      usage();
    } else {
      console.error(`Lỗi: Tuỳ chọn không hợp lệ: ${arg}`);
      usage();
    }
  }

  if (!homeDir) {
    homeDir = os.homedir();
  }

  if (!homeDir) {
    console.error('Lỗi: Không xác định được thư mục HOME.');
    process.exit(1);
  }

  homeDir = path.resolve(homeDir);
  nodeBin = path.resolve(nodeBin);
  return { homeDir, nodeBin, dryRun };
}

function stripExtendedPrefix(p) {
  if (p.startsWith('\\\\?\\') || p.startsWith('\\??\\')) {
    return p.slice(4);
  }
  return p;
}

function isSameLink(target, src) {
  try {
    const st = fs.lstatSync(target);
    if (!st.isSymbolicLink()) return false;
    let dest = stripExtendedPrefix(fs.readlinkSync(target));
    const normDest = path.resolve(path.dirname(target), dest);
    const normSrc = path.resolve(stripExtendedPrefix(src));
    if (process.platform === 'win32') {
      return normDest.toLowerCase() === normSrc.toLowerCase();
    }
    return normDest === normSrc;
  } catch (_) {
    return false;
  }
}

function existsOrLink(target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch (_) {
    return false;
  }
}

// Remove the symlinks under each of `dirs` that point into `claudeDir` at a file the repo no longer
// has (a file moved or deleted in the repo), so ~/.claude never keeps a dead rule, hook or skill.
// A symlinked directory is not entered; a link pointing anywhere else is the user's and is kept.
function pruneDeadLinks(dirs, claudeDir, dryRun) {
  const inRepo = (p) => {
    const rel = path.relative(claudeDir, p);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) {
        let dest;
        try { dest = path.resolve(dir, stripExtendedPrefix(fs.readlinkSync(p))); } catch (_) { continue; }
        if (!inRepo(dest) || fs.existsSync(dest)) continue;
        if (dryRun) { console.log(`[dry-run] Gỡ link chết: ${p} -> ${dest}`); continue; }
        fs.unlinkSync(p);
        console.log(`Đã gỡ link chết: ${p} -> ${dest}`);
      } else if (ent.isDirectory()) {
        walk(p);
      }
    }
  };
  for (const d of dirs) walk(d);
}

function backupItem(target, homeDir, backupDir, dryRun) {
  const relTarget = path.relative(homeDir, target);
  const backupTarget = path.join(backupDir, relTarget);
  if (dryRun) {
    console.log(`[dry-run] Sao lưu: ${target} -> ${backupTarget}`);
    return;
  }
  fs.mkdirSync(path.dirname(backupTarget), { recursive: true });
  fs.renameSync(target, backupTarget);
  console.log(`Đã sao lưu: ${target} -> ${backupTarget}`);
}

function installFileSymlink(src, target, homeDir, backupDir, dryRun) {
  if (isSameLink(target, src)) {
    console.log(`Đã có: ${target} -> ${src}`);
    return;
  }
  if (existsOrLink(target)) {
    backupItem(target, homeDir, backupDir, dryRun);
  }
  if (dryRun) {
    console.log(`[dry-run] Tạo symlink: ${target} -> ${src}`);
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmpTarget = `${target}.harness-tmp`;
  try { fs.unlinkSync(tmpTarget); } catch (_) {}
  try {
    fs.symlinkSync(src, tmpTarget, 'file');
  } catch (err) {
    try { fs.unlinkSync(tmpTarget); } catch (_) {}
    if (err.code === 'EPERM' || (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES'))) {
      console.error('Lỗi: Không thể tạo symlink do thiếu quyền (EPERM).');
      console.error('Trên Windows, vui lòng bật Developer Mode (Settings → System → For developers)');
      console.error('hoặc chạy terminal với quyền Administrator để cho phép tạo symlink.');
      process.exit(1);
    }
    throw err;
  }
  fs.renameSync(tmpTarget, target);
  console.log(`Đã tạo symlink: ${target} -> ${src}`);
}

function installSkillSymlink(src, target, homeDir, backupDir, dryRun) {
  if (isSameLink(target, src)) {
    console.log(`Đã có: ${target} -> ${src}`);
    return;
  }
  if (existsOrLink(target)) {
    backupItem(target, homeDir, backupDir, dryRun);
  }
  if (dryRun) {
    console.log(`[dry-run] Tạo symlink skill: ${target} -> ${src}`);
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(src, target, type);
  console.log(`Đã tạo symlink skill: ${target} -> ${src}`);
}

// A skill is a folder holding SKILL.md. git keeps a removed skill's folder when an ignored file stays in
// it (macOS .DS_Store), so such a folder is not linked, and a link already pointing at one is removed.
function installSkills(skillsDir, homeDir, backupDir, dryRun) {
  if (!fs.existsSync(skillsDir)) return;
  const isSkill = (dir) => fs.existsSync(path.join(dir, 'SKILL.md'));
  const names = fs.readdirSync(skillsDir, { withFileTypes: true })
    .filter((ent) => ent.isDirectory() && isSkill(path.join(skillsDir, ent.name)))
    .map((ent) => ent.name)
    .sort();
  const installed = path.join(homeDir, '.claude', 'skills');
  let links = [];
  try { links = fs.readdirSync(installed, { withFileTypes: true }).filter((ent) => ent.isSymbolicLink()); } catch (_) { /* none yet */ }
  for (const ent of links) {
    const p = path.join(installed, ent.name);
    let dest;
    try { dest = path.resolve(installed, stripExtendedPrefix(fs.readlinkSync(p))); } catch (_) { continue; }
    const rel = path.relative(skillsDir, dest);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || isSkill(dest)) continue;
    if (dryRun) { console.log(`[dry-run] Gỡ link skill không có SKILL.md: ${p} -> ${dest}`); continue; }
    fs.unlinkSync(p);
    console.log(`Đã gỡ link skill không có SKILL.md: ${p} -> ${dest}`);
  }
  for (const name of names) {
    installSkillSymlink(path.join(skillsDir, name), path.join(installed, name), homeDir, backupDir, dryRun);
  }
}

function collectFiles(dir, filter) {
  const results = [];
  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const ent of entries) {
      const fullPath = path.join(currentDir, ent.name);
      if (ent.isDirectory()) {
        if (!filter || filter(fullPath, true)) walk(fullPath);
      } else if (ent.isFile()) {
        if (!filter || filter(fullPath, false)) results.push(fullPath);
      }
    }
  }
  walk(dir);
  return results;
}

function main() {
  const { homeDir, nodeBin, dryRun } = parseArgs();
  const repoDir = path.resolve(__dirname);

  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const ts = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const backupDir = path.join(homeDir, '.claude', 'backups', `harness-install-${ts}`);

  // 1. Cài symlink claude files (trừ skills)
  const claudeDir = path.join(repoDir, 'claude');
  const claudeFiles = collectFiles(claudeDir, (p, isDir) => {
    const rel = path.relative(claudeDir, p);
    if (rel.split(path.sep)[0] === 'skills') return false;
    if (!isDir && path.basename(p) === '.DS_Store') return false;
    return true;
  }).sort((a, b) => {
    const relA = path.relative(repoDir, a).split(path.sep).join('/');
    const relB = path.relative(repoDir, b).split(path.sep).join('/');
    return relA.localeCompare(relB);
  });

  for (const src of claudeFiles) {
    const relClaude = path.relative(claudeDir, src);
    const target = path.join(homeDir, '.claude', relClaude);
    installFileSymlink(src, target, homeDir, backupDir, dryRun);
  }

  // 1b. Gỡ symlink trỏ vào file repo đã dời hay xoá
  const installedDirs = fs.readdirSync(claudeDir, { withFileTypes: true })
    .filter((ent) => ent.isDirectory())
    .map((ent) => path.join(homeDir, '.claude', ent.name));
  pruneDeadLinks(installedDirs, claudeDir, dryRun);

  // 2. Cài symlink claude skills (nguyên thư mục)
  installSkills(path.join(repoDir, 'claude', 'skills'), homeDir, backupDir, dryRun);

  // 3. Cài symlink agy files
  const agyDir = path.join(repoDir, 'agy');
  const agyFiles = collectFiles(agyDir, (p, isDir) => {
    if (!isDir) {
      const base = path.basename(p);
      if (base === '.DS_Store' || base === 'local.json' || base === 'tested-versions.json') return false;
    }
    return true;
  }).sort((a, b) => {
    const relA = path.relative(repoDir, a).split(path.sep).join('/');
    const relB = path.relative(repoDir, b).split(path.sep).join('/');
    return relA.localeCompare(relB);
  });

  for (const src of agyFiles) {
    const relAgy = path.relative(agyDir, src);
    const target = path.join(homeDir, '.gemini', 'config', relAgy);
    installFileSymlink(src, target, homeDir, backupDir, dryRun);
  }

  // 4. Copy each user's own files from their templates, never over one that exists:
  //    templates/rules-mine/*.md -> ~/.claude/rules/mine/, templates/agy-mine/*.md -> ~/.gemini/config/
  //    (agy loads that GEMINI.md beside the repo's AGENTS.md: the personal part stays off the repo).
  const templateSets = [
    [path.join(repoDir, 'templates', 'rules-mine'), path.join(homeDir, '.claude', 'rules', 'mine')],
    [path.join(repoDir, 'templates', 'agy-mine'), path.join(homeDir, '.gemini', 'config')],
  ];
  for (const [templatesDir, targetDir] of templateSets) {
    if (!fs.existsSync(templatesDir)) continue;
    const templateFiles = fs.readdirSync(templatesDir)
      .filter(f => f.endsWith('.md'))
      .sort();
    for (const fname of templateFiles) {
      const t = path.join(templatesDir, fname);
      const target = path.join(targetDir, fname);
      if (existsOrLink(target)) {
        console.log(`Đã có template: ${target} (bỏ qua)`);
      } else {
        if (dryRun) {
          console.log(`[dry-run] Copy template: ${t} -> ${target}`);
        } else {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.copyFileSync(t, target);
          console.log(`Đã copy template: ${target}`);
        }
      }
    }
  }

  // 5. Gộp hook bằng Node
  const mergeHooksScript = path.join(repoDir, 'tools', 'merge-hooks.cjs');
  const mergeArgs = [
    mergeHooksScript,
    '--home', homeDir,
    '--node', nodeBin,
    '--backup-dir', backupDir,
  ];
  if (dryRun) {
    mergeArgs.push('--dry-run');
  }
  const mergeRes = child_process.spawnSync(process.execPath, mergeArgs, { stdio: 'inherit' });
  if (mergeRes.status !== 0) {
    process.exit(mergeRes.status || 1);
  }

  // 6. pstack, the method layer of ntv-autopilot: only reported, never installed here (installing a plugin
  //    changes the machine's config; claude/skills/ntv-autopilot/adapters/pstack.md). ~/.claude is the source:
  //    Orca links its folders (plugins included) into each Claude profile and copies a settings.json key to a
  //    profile when it changes in ~/.claude, never the other way. So the fix runs against ~/.claude: inside an
  //    Orca session CLAUDE_CONFIG_DIR points at the profile, and a change there never reaches ~/.claude.
  const pstack = pstackStatus(path.join(homeDir, '.claude'));
  if (!pstack.installed || !pstack.enabled) {
    const how = pstack.installed
      ? 'chưa bật: claude plugin enable pstack@cursor-plugins --scope user'
      : 'chưa cài: claude plugin marketplace add cursor/plugins, rồi claude plugin install pstack@cursor-plugins --scope user';
    console.log(`Cảnh báo: pstack ${how}, chạy khi không đặt CLAUDE_CONFIG_DIR (bash: env -u CLAUDE_CONFIG_DIR <lệnh>) ` +
      '(xem claude/skills/ntv-autopilot/adapters/pstack.md).');
  }
}

// Whether pstack@cursor-plugins is installed at user scope (Claude Code counts a user or managed entry of a
// config's installed_plugins.json) and enabled in its settings.json.
function pstackStatus(configDir) {
  const read = (...p) => { try { return JSON.parse(fs.readFileSync(path.join(configDir, ...p), 'utf8')); } catch (_) { return null; } };
  const record = read('plugins', 'installed_plugins.json');
  const settings = read('settings.json');
  const entries = record && record.plugins && record.plugins['pstack@cursor-plugins'];
  return {
    installed: Array.isArray(entries) && entries.some((e) => e && (e.scope === 'user' || e.scope === 'managed')),
    enabled: Boolean(settings && settings.enabledPlugins && settings.enabledPlugins['pstack@cursor-plugins'] === true),
  };
}

if (require.main === module) {
  main();
}

module.exports = {
  main,
  isSameLink,
  existsOrLink,
  backupItem,
  installFileSymlink,
  installSkillSymlink,
  installSkills,
  pstackStatus,
  collectFiles,
  parseArgs,
};
