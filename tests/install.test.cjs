const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./lib/isolated-temp.cjs');
const child_process = require('node:child_process');

const repoDir = path.resolve(__dirname, '..');
const installScript = path.join(repoDir, 'install.cjs');

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-test-home-'));
}

function cleanupTempHome(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {}
}

function runInstall(home, extraArgs = []) {
  return child_process.spawnSync(process.execPath, [installScript, '--home', home, ...extraArgs], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
}

function getAllSymlinks(dir) {
  const symlinks = [];
  function walk(current) {
    if (!fs.existsSync(current)) return;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(current, ent.name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        symlinks.push(full);
      } else if (st.isDirectory()) {
        walk(full);
      }
    }
  }
  walk(dir);
  return symlinks;
}

function getExpectedSymlinkCount() {
  let count = 0;
  function walkDir(dir, filter) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!filter || filter(full, true)) walkDir(full, filter);
      } else if (ent.isFile()) {
        if (!filter || filter(full, false)) count++;
      }
    }
  }

  // core and claude files, both installed under ~/.claude (excluding skills and .DS_Store)
  for (const top of ['core', 'claude']) {
    walkDir(path.join(repoDir, top), (p, isDir) => {
      const rel = path.relative(path.join(repoDir, top), p);
      if (rel.split(path.sep)[0] === 'skills') return false;
      if (!isDir && path.basename(p) === '.DS_Store') return false;
      return true;
    });
  }

  // claude skills dirs (linked to both ~/.claude/skills and ~/.gemini/config/skills)
  const skillsDir = path.join(repoDir, 'core', 'skills');
  if (fs.existsSync(skillsDir)) {
    const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isDirectory() && fs.existsSync(path.join(skillsDir, ent.name, 'SKILL.md'))) count += 2;
    }
  }

  // agy files (excluding .DS_Store, local.json, tested-versions.json)
  walkDir(path.join(repoDir, 'agy'), (p, isDir) => {
    if (!isDir) {
      const base = path.basename(p);
      if (base === '.DS_Store' || base === 'local.json' || base === 'tested-versions.json') return false;
    }
    return true;
  });

  return count;
}

function countHooksInSettings(settings) {
  let count = 0;
  for (const event of Object.keys(settings.hooks || {})) {
    for (const group of settings.hooks[event] || []) {
      for (const _h of group.hooks || []) {
        count++;
      }
    }
  }
  return count;
}

test('1. clean home: symlinks, repo resolution, every shared hook in OS format, templates, no backup', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);

  // Symlink count check
  const symlinks = getAllSymlinks(home);
  const expectedCount = getExpectedSymlinkCount();
  assert.strictEqual(symlinks.length, expectedCount, `Expected ${expectedCount} symlinks, got ${symlinks.length}`);

  // All symlinks resolve to files in repo
  const canonicalRepo = fs.realpathSync(repoDir).toLowerCase();
  for (const symlink of symlinks) {
    let dest = fs.readlinkSync(symlink);
    if (dest.startsWith('\\\\?\\') || dest.startsWith('\\??\\')) {
      dest = dest.slice(4);
    }
    const resolved = path.resolve(path.dirname(symlink), dest);
    assert.ok(fs.existsSync(resolved), `Symlink target does not exist: ${symlink} -> ${dest}`);
    const canonicalTarget = fs.realpathSync(symlink).toLowerCase();
    assert.ok(
      canonicalTarget.startsWith(canonicalRepo),
      `Symlink target not in repo: ${symlink} -> ${canonicalTarget} (repo: ${canonicalRepo})`
    );
  }

  // Settings has every hook of the shared settings, in the OS format
  const settingsPath = path.join(home, '.claude', 'settings.json');
  assert.ok(fs.existsSync(settingsPath), 'settings.json does not exist');
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));

  let hookCount = 0;
  for (const event of Object.keys(settings.hooks || {})) {
    for (const group of settings.hooks[event] || []) {
      for (const h of group.hooks || []) {
        hookCount++;
        assert.strictEqual(h.type, 'command');
        assert.strictEqual(typeof h.command, 'string');
        if (process.platform === 'win32') {
          assert.ok(Array.isArray(h.args), `Hook should have args on win32: ${JSON.stringify(h)}`);
          assert.ok(!h.command.includes('\\'), `Command path must use / on win32: ${h.command}`);
          for (const arg of h.args) {
            assert.ok(!arg.includes('\\'), `Arg path must use / on win32: ${arg}`);
          }
        } else {
          assert.strictEqual(h.args, undefined, `Hook should not have args on non-win32: ${JSON.stringify(h)}`);
        }
      }
    }
  }
  assert.strictEqual(hookCount, sharedHooks().length, `Expected ${sharedHooks().length} hooks, found ${hookCount}`);

  // 3 templates copied
  const templates = ['identities.md', 'knowledge-index.md', 'user-profile.md'];
  for (const tmpl of templates) {
    const tmplPath = path.join(home, '.claude', 'rules', 'mine', tmpl);
    assert.ok(fs.existsSync(tmplPath), `Template missing: ${tmplPath}`);
    const st = fs.lstatSync(tmplPath);
    assert.ok(!st.isSymbolicLink(), `Template should be a real copy, not symlink: ${tmplPath}`);
    assert.ok(st.isFile());
    const originalContent = fs.readFileSync(path.join(repoDir, 'templates', 'rules-mine', tmpl), 'utf8');
    const installedContent = fs.readFileSync(tmplPath, 'utf8');
    assert.strictEqual(installedContent, originalContent);
  }

  // agy: the repo's AGENTS.md is a symlink; legacy GEMINI.md is not created; rules/mine/*.md are ported to rules/mine-*.md
  const agyAgents = path.join(home, '.gemini', 'config', 'AGENTS.md');
  assert.ok(fs.lstatSync(agyAgents).isSymbolicLink(), 'agy AGENTS.md comes from the repo');
  assert.throws(
    () => fs.lstatSync(path.join(home, '.gemini', 'config', 'GEMINI.md')),
    /ENOENT/,
    'legacy GEMINI.md must not be created'
  );
  for (const tmpl of templates) {
    const portedPath = path.join(home, '.gemini', 'config', 'rules', `mine-${tmpl}`);
    assert.ok(fs.existsSync(portedPath), `Ported agy mine rule missing: ${portedPath}`);
    const pst = fs.lstatSync(portedPath);
    assert.ok(!pst.isSymbolicLink() && pst.isFile(), `Ported agy mine rule should be a regular file: ${portedPath}`);
    const ported = fs.readFileSync(portedPath, 'utf8');
    assert.ok(
      ported.startsWith(`---\ntrigger: always_on\n---\n<!-- generated by agent-harness install.cjs from ~/.claude/rules/mine/${tmpl};`),
      `missing frontmatter/marker in ${portedPath}`
    );
  }
  const portedKnowledge = fs.readFileSync(path.join(home, '.gemini', 'config', 'rules', 'mine-knowledge-index.md'), 'utf8');
  assert.ok(portedKnowledge.includes('→ ~/.claude/knowledge/orca.md'), 'relative knowledge/orca.md should be rewritten to ~/.claude/knowledge/orca.md');
  assert.ok(!portedKnowledge.includes('→ knowledge/orca.md'), 'relative knowledge/orca.md should not remain unprefixed');

  // No backup directory
  const backupDir = path.join(home, '.claude', 'backups');
  assert.ok(!fs.existsSync(backupDir), 'Backup directory should not exist on fresh install');
});

test('2. second run: settings and hooks.json byte identical, no new backup, no new symlink', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const firstRes = runInstall(home);
  assert.strictEqual(firstRes.status, 0, `first install failed: ${firstRes.stderr}`);

  const settingsPath = path.join(home, '.claude', 'settings.json');
  const hooksPath = path.join(home, '.gemini', 'config', 'hooks.json');
  const settingsBefore = fs.readFileSync(settingsPath);
  const hooksBefore = fs.readFileSync(hooksPath);
  const symlinksBefore = getAllSymlinks(home);
  // The user edited their ~/.claude/rules/mine/identities.md: rerun updates mine-identities.md without backup, 3rd run is idempotent.
  const userIdentities = path.join(home, '.claude', 'rules', 'mine', 'identities.md');
  const portedIdentities = path.join(home, '.gemini', 'config', 'rules', 'mine-identities.md');
  fs.writeFileSync(userIdentities, '# filled in\n', 'utf8');

  const secondRes = runInstall(home);
  assert.strictEqual(secondRes.status, 0, `second install failed: ${secondRes.stderr}`);

  const settingsAfter = fs.readFileSync(settingsPath);
  const hooksAfter = fs.readFileSync(hooksPath);
  const symlinksAfter = getAllSymlinks(home);

  assert.deepStrictEqual(settingsAfter, settingsBefore, 'settings.json changed on second run');
  assert.deepStrictEqual(hooksAfter, hooksBefore, 'hooks.json changed on second run');
  assert.strictEqual(symlinksAfter.length, symlinksBefore.length, 'Symlink count changed on second run');
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'backups')), 'Backup directory created on second run');
  assert.strictEqual(fs.readFileSync(userIdentities, 'utf8'), '# filled in\n', 'the filled-in identities.md is kept');
  const updatedPorted = fs.readFileSync(portedIdentities, 'utf8');
  assert.ok(updatedPorted.endsWith('\n# filled in\n'), 'mine-identities.md should reflect updated identities.md');

  const thirdRes = runInstall(home);
  assert.strictEqual(thirdRes.status, 0, `third install failed: ${thirdRes.stderr}`);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'backups')), 'Backup directory created on third run');
  assert.strictEqual(fs.readFileSync(portedIdentities, 'utf8'), updatedPorted, 'third run must be byte-identical');
});

test('2b. a link to a file the repo moved is removed; the moved file is linked; a link elsewhere is kept', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));
  // The shape a move leaves behind: core/rules/mine/x.md moved to core/rules/agent-harness/x.md,
  // so ~/.claude/rules/mine/x.md still points at the old repo path.
  const moved = path.join(home, '.claude', 'rules', 'mine', 'communication-style.md');
  fs.mkdirSync(path.dirname(moved), { recursive: true });
  fs.symlinkSync(path.join(repoDir, 'core', 'rules', 'mine', 'communication-style.md'), moved, 'file');
  const own = path.join(home, '.claude', 'hooks', 'my-hook.cjs');
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.symlinkSync(path.join(home, 'elsewhere', 'gone.cjs'), own, 'file');
  const mine = path.join(home, '.claude', 'rules', 'mine', 'identities.md');
  fs.writeFileSync(mine, 'mine');
  // A home installed before the move to core/: a link into the old claude/hooks for a file removed since.
  const old = path.join(home, '.claude', 'hooks', 'gone-before-core.cjs');
  fs.symlinkSync(path.join(repoDir, 'claude', 'hooks', 'gone-before-core.cjs'), old, 'file');

  // A dead link inside a directory the user linked in is not walked into.
  const linkedDir = path.join(home, 'my-skill');
  fs.mkdirSync(linkedDir);
  fs.symlinkSync(path.join(repoDir, 'core', 'skills', 'gone', 'SKILL.md'), path.join(linkedDir, 'SKILL.md'), 'file');
  fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
  fs.symlinkSync(linkedDir, path.join(home, '.claude', 'skills', 'my-skill'), 'dir');

  const dry = runInstall(home, ['--dry-run']);
  assert.strictEqual(dry.status, 0, dry.stderr);
  assert.ok(fs.lstatSync(moved).isSymbolicLink(), 'a dry run removes nothing');
  const res = runInstall(home);
  assert.strictEqual(res.status, 0, res.stderr);
  assert.throws(() => fs.lstatSync(moved), /ENOENT/, 'the dead link into the repo is gone');
  assert.throws(() => fs.lstatSync(old), /ENOENT/, 'a dead link into the old claude/ location is gone');
  assert.ok(fs.lstatSync(path.join(linkedDir, 'SKILL.md')).isSymbolicLink(), 'a linked directory is not walked into');
  assert.ok(fs.lstatSync(own).isSymbolicLink(), 'a link pointing outside the repo is the user\'s');
  assert.strictEqual(fs.readFileSync(mine, 'utf8'), 'mine', 'a personal rule file is untouched');
  const now = path.join(home, '.claude', 'rules', 'agent-harness', 'communication-style.md');
  assert.strictEqual(fs.realpathSync(now), fs.realpathSync(path.join(repoDir, 'core', 'rules', 'agent-harness', 'communication-style.md')));
});

test('2c. a skill folder git left behind with only an ignored file is not linked, and its old link is removed', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));
  const { installSkills } = require(installScript);
  // The shape a removed skill leaves on macOS: its folder stays, holding only .DS_Store.
  const skills = path.join(home, 'repo-skills');
  fs.mkdirSync(path.join(skills, 'kept'), { recursive: true });
  fs.writeFileSync(path.join(skills, 'kept', 'SKILL.md'), '---\nname: kept\n---\n');
  fs.mkdirSync(path.join(skills, 'removed'));
  fs.writeFileSync(path.join(skills, 'removed', '.DS_Store'), 'x');
  const installed = path.join(home, '.claude', 'skills');
  fs.mkdirSync(installed, { recursive: true });
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(path.join(skills, 'removed'), path.join(installed, 'removed'), type);
  const own = path.join(home, 'my-skill');
  fs.mkdirSync(own);
  fs.symlinkSync(own, path.join(installed, 'my-skill'), type);
  const backups = path.join(home, 'backups');
  const log = console.log;
  console.log = () => {};
  try {
    installSkills(skills, home, backups, true);
    assert.ok(fs.lstatSync(path.join(installed, 'removed')).isSymbolicLink(), 'a dry run removes nothing');
    installSkills(skills, home, backups, false);
  } finally { console.log = log; }
  assert.strictEqual(fs.realpathSync(path.join(installed, 'kept')), fs.realpathSync(path.join(skills, 'kept')), 'a skill is linked');
  assert.throws(() => fs.lstatSync(path.join(installed, 'removed')), /ENOENT/, 'the link to a folder with no SKILL.md is gone');
  assert.ok(fs.lstatSync(path.join(installed, 'my-skill')).isSymbolicLink(), 'a link pointing outside the repo is the user\'s');
});

test('3. dry-run on empty home does not create any files', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const res = runInstall(home, ['--dry-run']);
  assert.strictEqual(res.status, 0, `dry-run failed: ${res.stderr}`);

  const files = fs.readdirSync(home);
  assert.strictEqual(files.length, 0, `dry-run created files: ${files.join(', ')}`);
  assert.match(res.stdout, /gỡ 0 lệnh/, 'a hook not linked yet is not reported as removed');
});

test('4. existing normal CLAUDE.md and custom hook: CLAUDE.md backed up, custom hook kept, every shared hook added', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const claudeDir = path.join(home, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  const claudeMdPath = path.join(claudeDir, 'CLAUDE.md');
  const customClaudeContent = '# Custom User Rules\n';
  fs.writeFileSync(claudeMdPath, customClaudeContent, 'utf8');

  const customHookCmd = 'echo custom-hook-strange-unique';
  const customSettings = {
    hooks: {
      PostToolUse: [
        {
          matcher: 'Bash',
          hooks: [
            {
              type: 'command',
              command: customHookCmd,
            },
          ],
        },
      ],
    },
  };
  fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify(customSettings, null, 2) + '\n', 'utf8');

  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);

  // CLAUDE.md is now a symlink
  assert.ok(fs.lstatSync(claudeMdPath).isSymbolicLink(), 'CLAUDE.md should be replaced with a symlink');

  // Old CLAUDE.md and old settings.json are in backup
  const backupsDir = path.join(claudeDir, 'backups');
  assert.ok(fs.existsSync(backupsDir), 'Backup directory should exist');
  const backupEntries = fs.readdirSync(backupsDir).filter((d) => d.startsWith('harness-install-'));
  assert.ok(backupEntries.length >= 1, 'At least one backup folder should exist');
  const backupFolder = path.join(backupsDir, backupEntries[0]);

  const backedUpClaudeMd = path.join(backupFolder, '.claude', 'CLAUDE.md');
  assert.ok(fs.existsSync(backedUpClaudeMd), `Backed up CLAUDE.md missing: ${backedUpClaudeMd}`);
  assert.strictEqual(fs.readFileSync(backedUpClaudeMd, 'utf8'), customClaudeContent);

  const backedUpSettings = path.join(backupFolder, '.claude', 'settings.json');
  assert.ok(fs.existsSync(backedUpSettings), `Backed up settings.json missing: ${backedUpSettings}`);

  // In new settings: the custom hook kept, every hook of the shared settings added
  const newSettings = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
  let foundCustomHook = false;
  for (const group of newSettings.hooks.PostToolUse || []) {
    for (const h of group.hooks || []) {
      if (h.command === customHookCmd) {
        foundCustomHook = true;
      }
    }
  }
  assert.ok(foundCustomHook, 'Custom hook was removed');
  assert.strictEqual(countHooksInSettings(newSettings), sharedHooks().length + 1, 'the custom hook and every shared hook');
});

test('5. settings already has every shared hook in shell form: merge adds 0 hooks on any OS', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const claudeDir = path.join(home, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });

  // Read shared claude settings and replace placeholders
  const rawShared = fs.readFileSync(path.join(repoDir, 'settings', 'claude-settings.shared.json'), 'utf8');
  const normHome = process.platform === 'win32' ? home.replace(/\\/g, '/') : home;
  // The node the installer itself picks, so the fixture matches what an install writes.
  const installNode = require('../tools/node-bin.cjs').getNodeBin();
  const normNode = process.platform === 'win32' ? installNode.replace(/\\/g, '/') : installNode;
  const shellFormContent = rawShared.split('{HOME}').join(normHome).split('{NODE}').join(normNode);

  const settingsPath = path.join(claudeDir, 'settings.json');
  fs.writeFileSync(settingsPath, shellFormContent, 'utf8');

  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);

  const updatedSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.strictEqual(countHooksInSettings(updatedSettings), sharedHooks().length, 'no hook added or removed');
  assert.ok(!fs.existsSync(path.join(claudeDir, 'backups')), 'No backup should be created when 0 hooks added');
});

test('5b. a harness hook installed under an older matcher takes the shared matcher', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));
  const claudeDir = path.join(home, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  const rawShared = fs.readFileSync(path.join(repoDir, 'settings', 'claude-settings.shared.json'), 'utf8');
  const normHome = process.platform === 'win32' ? home.replace(/\\/g, '/') : home;
  const normNode = process.platform === 'win32' ? process.execPath.replace(/\\/g, '/') : process.execPath;
  const old = JSON.parse(rawShared.split('{HOME}').join(normHome).split('{NODE}').join(normNode));
  const isGuard = (g) => g.hooks.some((h) => /secret-file-guard\.cjs/.test(h.command));
  const shared = old.hooks.PreToolUse.find(isGuard).matcher;
  old.hooks.PreToolUse.find(isGuard).matcher = 'Write|Edit|MultiEdit|NotebookEdit';
  old.hooks.PreToolUse.push({ matcher: 'Read', hooks: [{ type: 'command', command: 'echo mine' }, { type: 'command', command: `"${normNode}" "${normHome}/.claude/hooks/x-user.cjs"` }] });
  const settingsPath = path.join(claudeDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify(old, null, 2), 'utf8');

  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);
  const updated = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.strictEqual(updated.hooks.PreToolUse.find(isGuard).matcher, shared);
  assert.ok(shared.includes('Bash'));
  assert.strictEqual(updated.hooks.PreToolUse.filter(isGuard).length, 1, 'no second group for the same hook');
  assert.strictEqual(updated.hooks.PreToolUse.find((g) => g.hooks.some((h) => h.command === 'echo mine')).matcher, 'Read');
});

test('5c. a hook pointing at a harness script the repo dropped is removed; a user hook is kept', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));
  const claudeDir = path.join(home, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  const normHome = process.platform === 'win32' ? home.replace(/\\/g, '/') : home;
  const normNode = process.platform === 'win32' ? process.execPath.replace(/\\/g, '/') : process.execPath;
  const dropped = `"${normNode}" "${normHome}/.claude/hooks/retired-guard.cjs"`;
  const mine = `"${normNode}" "${normHome}/my-hooks/mine.cjs"`;
  const settingsPath = path.join(claudeDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { PreToolUse: [
    { matcher: 'Bash', hooks: [{ type: 'command', command: dropped }] },
    { matcher: 'Read', hooks: [{ type: 'command', command: mine }, { type: 'command', command: dropped }] },
  ] } }, null, 2), 'utf8');

  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);
  const commands = JSON.parse(fs.readFileSync(settingsPath, 'utf8')).hooks.PreToolUse.flatMap((g) => g.hooks.map((h) => [h.command, ...(h.args || [])].join(' ')));
  assert.ok(!commands.some((c) => c.includes('retired-guard.cjs')), 'the dead harness hook is gone');
  assert.ok(commands.some((c) => c.includes('my-hooks/mine.cjs')), 'a hook outside ~/.claude/hooks is the user\'s');
});

test('5d. autoMode: the shared block replaces the installed one whole; other settings are kept', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));
  const claudeDir = path.join(home, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  const settingsPath = path.join(claudeDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    permissions: { allow: ['Bash(git status:*)'] },
    autoMode: { allow: ['$defaults', 'Old Rule: a rule the repo no longer ships.'] },
  }, null, 2), 'utf8');

  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);
  const shared = JSON.parse(fs.readFileSync(path.join(repoDir, 'settings', 'claude-settings.shared.json'), 'utf8'));
  const after = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.deepStrictEqual(after.autoMode, shared.autoMode, 'autoMode equals the shared block');
  assert.ok(!JSON.stringify(after.autoMode).includes('Old Rule'), 'a rule the repo dropped is gone');
  assert.deepStrictEqual(after.permissions, { allow: ['Bash(git status:*)'] }, 'permissions untouched');
});

test('6. existing .gemini/config/hooks.json with orca-status: claude-bridge added, orca-status preserved', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const agyDir = path.join(home, '.gemini', 'config');
  fs.mkdirSync(agyDir, { recursive: true });
  const agyHooksPath = path.join(agyDir, 'hooks.json');
  const originalOrcaStatus = { enabled: true, frequency: 'high', meta: { id: 123 } };
  fs.writeFileSync(agyHooksPath, JSON.stringify({ 'orca-status': originalOrcaStatus }, null, 2) + '\n', 'utf8');

  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);

  const updatedAgyHooks = JSON.parse(fs.readFileSync(agyHooksPath, 'utf8'));
  assert.deepStrictEqual(updatedAgyHooks['orca-status'], originalOrcaStatus, 'orca-status modified');
  assert.ok(updatedAgyHooks['claude-bridge'], 'claude-bridge not added');
  const preMatcher = (updatedAgyHooks['claude-bridge'].PreToolUse || [])[0]?.matcher || '';
  assert.ok(preMatcher.split('|').includes('ask_question'), `PreToolUse matcher missing ask_question: ${preMatcher}`);
  assert.strictEqual(updatedAgyHooks['claude-bridge'].PreToolUse[0].hooks[0].timeout, 30);
  assert.strictEqual(updatedAgyHooks['claude-bridge'].PostToolUse[0].hooks[0].timeout, 30);
});

test('6b. existing .gemini/config/hooks.json with older claude-bridge: upgraded in place, backed up, orca-status preserved', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const agyDir = path.join(home, '.gemini', 'config');
  fs.mkdirSync(agyDir, { recursive: true });
  const agyHooksPath = path.join(agyDir, 'hooks.json');
  const originalOrcaStatus = { enabled: true, meta: { id: 456 } };
  const oldBridge = {
    PreToolUse: [
      {
        matcher: 'read_file|run_command',
        hooks: [{ type: 'command', command: 'node /old/claude-hook-bridge.cjs PreToolUse', timeout: 15 }],
      },
    ],
    PostToolUse: [
      {
        matcher: 'run_command',
        hooks: [{ type: 'command', command: 'node /old/claude-hook-bridge.cjs PostToolUse', timeout: 10 }],
      },
    ],
  };
  fs.writeFileSync(agyHooksPath, JSON.stringify({ 'orca-status': originalOrcaStatus, 'claude-bridge': oldBridge }, null, 2) + '\n', 'utf8');

  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);
  assert.match(res.stdout, /đã cập nhật claude-bridge/);

  const updated = JSON.parse(fs.readFileSync(agyHooksPath, 'utf8'));
  assert.deepStrictEqual(updated['orca-status'], originalOrcaStatus, 'orca-status must be preserved');
  const preGroup = updated['claude-bridge'].PreToolUse[0];
  assert.ok(preGroup.matcher.split('|').includes('ask_question'), `upgraded matcher missing ask_question: ${preGroup.matcher}`);
  assert.strictEqual(preGroup.hooks[0].timeout, 30);
  assert.strictEqual(updated['claude-bridge'].PostToolUse[0].hooks[0].timeout, 30);

  const backupsDir = path.join(home, '.claude', 'backups');
  const backupEntries = fs.readdirSync(backupsDir).filter((d) => d.startsWith('harness-install-'));
  assert.ok(backupEntries.length >= 1, 'backup directory should exist after updating claude-bridge');
  const backedUpHooks = path.join(backupsDir, backupEntries[0], '.gemini', 'config', 'hooks.json');
  assert.ok(fs.existsSync(backedUpHooks), `backed up hooks.json missing: ${backedUpHooks}`);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(backedUpHooks, 'utf8'))['claude-bridge'], oldBridge);
});

// The hooks of the shared settings, one per (event, matcher, command).
function sharedHooks() {
  const shared = JSON.parse(fs.readFileSync(path.join(repoDir, 'settings', 'claude-settings.shared.json'), 'utf8'));
  return Object.entries(shared.hooks).flatMap(([event, groups]) => groups.flatMap((g) => g.hooks.map((h) => ({ event, matcher: g.matcher, h }))));
}

// A benign call of the event, shaped as Claude Code sends it (https://code.claude.com/docs/en/hooks, input of each event).
function benignPayload(event, matcher, cwd) {
  const transcript = path.join(cwd, 'transcript.jsonl');
  if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, '');
  const p = { session_id: 'test-session', cwd, transcript_path: transcript, hook_event_name: event };
  const bash = { tool_name: 'Bash', tool_input: { command: 'ls' } };
  if (event === 'UserPromptSubmit') return { ...p, prompt: 'hello world' };
  if (event === 'SessionStart') return { ...p, source: 'startup' };
  if (event === 'PostToolUse') return { ...p, ...bash, tool_response: { stdout: '', stderr: '' } };
  if (event === 'PostToolUseFailure') return { ...p, ...bash, error: 'failed command' };
  if (event === 'PermissionDenied') return { ...p, ...bash };
  if (event === 'PreToolUse') {
    if (/Edit|Write/.test(matcher || '')) return { ...p, tool_name: 'Write', tool_input: { file_path: path.join(cwd, 'test.txt'), content: 'x' } };
    if (/Agent|Task/.test(matcher || '')) return { ...p, tool_name: 'Agent', tool_input: { description: 'read', prompt: 'read a.md', subagent_type: 'ntv-scout', run_in_background: true } };
    return { ...p, ...bash };
  }
  return p;
}

test('7. every hook of the installed settings runs as Claude Code calls it and lets a benign call through (exit 0, no stack)', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const installRes = runInstall(home);
  assert.strictEqual(installRes.status, 0, `install failed: ${installRes.stderr}`);

  const settings = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
  const installed = Object.entries(settings.hooks || {}).flatMap(([event, groups]) =>
    groups.flatMap((g) => (g.hooks || []).map((h) => ({ event, matcher: g.matcher, h }))));
  assert.strictEqual(installed.length, sharedHooks().length, 'one installed hook per hook of the shared settings');

  for (const { event, matcher, h } of installed) {
    const input = JSON.stringify(benignPayload(event, matcher, home));
    const opts = { input, encoding: 'utf8', timeout: 20000, env: { ...process.env, HOME: home, USERPROFILE: home } };
    const res = Array.isArray(h.args) ? child_process.spawnSync(h.command, h.args, opts) : child_process.spawnSync('sh', ['-c', h.command], opts);
    const name = `${event} ${matcher || '*'} ${Array.isArray(h.args) ? h.args.join(' ') : h.command}`;
    assert.strictEqual(res.status, 0, `${name}: exit ${res.status}\nstderr: ${res.stderr}\nstdout: ${res.stdout}`);
    assert.doesNotMatch(res.stderr || '', /\n\s+at\s/, `${name}: stack trace`);
  }
});

test('8. install --node <path> uses specified node binary', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const customNode = path.join(os.tmpdir(), 'custom-node-bin');
  const res = runInstall(home, ['--node', customNode]);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);

  const settings = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
  const sampleHook = settings.hooks.PostToolUse[0].hooks[0];
  if (process.platform === 'win32') {
    assert.strictEqual(sampleHook.command, customNode.replace(/\\/g, '/'));
  } else {
    assert.ok(sampleHook.command.includes(`"${customNode}"`));
  }
});

test('9. install --node without argument fails with exit 1 and error message', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const res = runInstall(home, ['--node']);
  assert.strictEqual(res.status, 1, 'Expected exit code 1');
  assert.ok(
    res.stderr.includes('Lỗi: --node cần một tham số đường dẫn.'),
    `Expected error message in stderr, got: ${res.stderr}`
  );
});

test('10. HARNESS_PLATFORM=win32 generates quoted node and script paths in hooks.json', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });

  const customWinNode = 'C:\\Program Files\\nodejs\\node.exe';
  const res = child_process.spawnSync(
    process.execPath,
    [
      path.join(repoDir, 'tools', 'merge-hooks.cjs'),
      '--home', home,
      '--node', customWinNode,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, HARNESS_PLATFORM: 'win32' },
    }
  );
  assert.strictEqual(res.status, 0, `merge-hooks failed: ${res.stderr}\n${res.stdout}`);

  const agyHooksPath = path.join(home, '.gemini', 'config', 'hooks.json');
  assert.ok(fs.existsSync(agyHooksPath), 'hooks.json does not exist');
  const agyHooks = JSON.parse(fs.readFileSync(agyHooksPath, 'utf8'));
  const bridge = agyHooks['claude-bridge'];
  assert.ok(bridge, 'claude-bridge missing in hooks.json');

  function checkCmd(cmd) {
    assert.match(
      cmd,
      /^"[^"]+" "[^"]+"\s+\w+$/,
      `Command should have quoted node and script paths on win32: ${cmd}`
    );
    assert.ok(!cmd.includes('\\'), `Command should use forward slashes: ${cmd}`);
    assert.ok(cmd.startsWith('"C:/Program Files/nodejs/node.exe"'), `Command should start with quoted node: ${cmd}`);
  }

  for (const item of bridge.PreInvocation || []) {
    checkCmd(item.command);
  }
  for (const group of bridge.PreToolUse || []) {
    for (const h of group.hooks || []) {
      checkCmd(h.command);
    }
  }
  for (const group of bridge.PostToolUse || []) {
    for (const h of group.hooks || []) {
      checkCmd(h.command);
    }
  }
  for (const item of bridge.Stop || []) {
    checkCmd(item.command);
  }
});

test('11. install warns when ~/.claude lacks pstack or has it disabled, and is silent when it is enabled', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));
  const warning = (out) => out.split('\n').filter((l) => /Cảnh báo: pstack/.test(l));

  const none = runInstall(home);
  assert.strictEqual(none.status, 0, none.stderr);
  assert.deepStrictEqual(warning(none.stdout).length, 1, none.stdout);
  assert.match(warning(none.stdout)[0], /chưa cài: claude plugin marketplace add cursor\/plugins, rồi claude plugin install pstack@cursor-plugins --scope user/);
  // An Orca session points CLAUDE_CONFIG_DIR at its profile, whose changes never reach ~/.claude.
  assert.match(warning(none.stdout)[0], /không đặt CLAUDE_CONFIG_DIR \(bash: env -u CLAUDE_CONFIG_DIR <lệnh>\)/);

  // The record Claude Code writes on install (shape of a real installed_plugins.json).
  const plugins = path.join(home, '.claude', 'plugins');
  fs.mkdirSync(plugins, { recursive: true });
  const record = (scope) => fs.writeFileSync(path.join(plugins, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
    'pstack@cursor-plugins': [{ scope, installPath: path.join(plugins, 'cache', 'cursor-plugins', 'pstack', '0.15.51'), version: '0.15.51' }],
  } }));
  record('project');
  assert.match(warning(runInstall(home).stdout)[0] || '', /chưa cài/, 'a project-scope install is not the user\'s');
  record('user');
  const off = runInstall(home);
  assert.match(warning(off.stdout)[0] || '', /chưa bật: claude plugin enable pstack@cursor-plugins --scope user/, off.stdout);

  const settingsPath = path.join(home, '.claude', 'settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  settings.enabledPlugins = { 'pstack@cursor-plugins': true };
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  const on = runInstall(home);
  assert.strictEqual(on.status, 0, on.stderr);
  assert.deepStrictEqual(warning(on.stdout), [], 'installed and enabled: no warning');
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).enabledPlugins['pstack@cursor-plugins'], true, 'the install keeps it enabled');
});

test('.gitattributes keeps checkouts LF when core.autocrlf=true', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-test-eol-'));
  try {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, 'no-global-config'), GIT_CONFIG_NOSYSTEM: '1' };
    const git = (...args) => {
      const res = child_process.spawnSync('git', ['-c', 'core.autocrlf=true', ...args], { cwd: dir, encoding: 'utf8', env });
      assert.strictEqual(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
    };
    git('init', '-q');
    fs.copyFileSync(path.join(repoDir, '.gitattributes'), path.join(dir, '.gitattributes'));
    const file = path.join(dir, 'rule.md');
    const text = 'line one\nline two\n';
    fs.writeFileSync(file, text);
    git('add', '-A');
    fs.rmSync(file);
    git('checkout-index', '-f', '--all');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function runMergeHooks(home, extraArgs = [], env = {}) {
  return child_process.spawnSync(
    process.execPath,
    [path.join(repoDir, 'tools', 'merge-hooks.cjs'), '--home', home, ...extraArgs],
    { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, ...env } }
  );
}

test('merge-hooks run on its own writes the node found on PATH, not the versioned path node runs from', { skip: process.platform === 'win32' }, (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));
  const binDir = path.join(home, 'bin');
  fs.mkdirSync(binDir);
  fs.symlinkSync(process.execPath, path.join(binDir, 'node'));

  const res = runMergeHooks(home, [], { PATH: `${binDir}${path.delimiter}${process.env.PATH}` });
  assert.strictEqual(res.status, 0, `merge-hooks failed: ${res.stderr}`);

  const settings = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
  const commands = Object.values(settings.hooks).flat().flatMap((g) => g.hooks.map((h) => h.command));
  assert.ok(commands.length > 0);
  for (const c of commands) {
    assert.ok(c.startsWith(`"${path.join(binDir, 'node')}" `), `hook should call the PATH node: ${c}`);
  }
});

test('reinstall moves an installed harness hook off a node that no longer exists, other hooks untouched', { skip: process.platform === 'win32' }, (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));
  const goodNode = path.join(home, 'good-node');

  // A first install, then the state an upgrade leaves: one harness hook on a deleted versioned node.
  assert.strictEqual(runMergeHooks(home, ['--node', goodNode]).status, 0);
  const settingsPath = path.join(home, '.claude', 'settings.json');
  const before = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const goneNode = '/opt/homebrew/Cellar/node/0.0.0_1/bin/node';
  const ask = before.hooks.PreToolUse.find((g) => g.hooks.some((h) => h.command.includes('agent-background-guard.cjs')));
  const askHook = ask.hooks.find((h) => h.command.includes('agent-background-guard.cjs'));
  askHook.command = askHook.command.replace(`"${goodNode}"`, `"${goneNode}"`);
  const foreign = { type: 'command', command: '/bin/sh /somewhere/else/hook.sh' };
  before.hooks.PreToolUse.push({ matcher: '*', hooks: [foreign] });
  // The user's own copy of that hook under another matcher, also on the deleted node: repaired too.
  before.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ ...askHook }] });
  // A harness hook the user wrapped (env before node): left as the user wrote it.
  const wrappedGroup = before.hooks.PostToolUse[0];
  const wrapped = wrappedGroup.hooks[0];
  wrapped.command = `NODE_OPTIONS=--max-old-space-size=64 ${wrapped.command.replace(`"${goodNode}"`, `"${goneNode}"`)}`;
  const wrappedCommand = wrapped.command;
  fs.writeFileSync(settingsPath, JSON.stringify(before, null, 2));
  const count = (s) => Object.values(s.hooks).flat().reduce((n, g) => n + g.hooks.length, 0);

  const res = runMergeHooks(home, ['--node', goodNode]);
  assert.strictEqual(res.status, 0, `merge-hooks failed: ${res.stderr}`);
  assert.match(res.stdout, /đổi lệnh chạy 2 lệnh/);

  const after = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const askAfter = after.hooks.PreToolUse.flatMap((g) => g.hooks).filter((h) => h.command.includes('agent-background-guard.cjs'));
  assert.strictEqual(askAfter.length, 2);
  for (const h of askAfter) assert.ok(h.command.startsWith(`"${goodNode}" `), h.command);
  assert.strictEqual(after.hooks.PostToolUse[0].hooks[0].command, wrappedCommand, 'a wrapped hook is left alone');
  assert.ok(after.hooks.PreToolUse.some((g) => g.hooks.some((h) => h.command === foreign.command)), 'a hook the harness does not own stays');
  assert.strictEqual(count(after), count(before), 'no hook added or lost');

  // Nothing left to change: a second run writes nothing.
  const again = runMergeHooks(home, ['--node', goodNode]);
  assert.match(again.stdout, /đổi lệnh chạy 0 lệnh/);
});

// Windows emulated on a POSIX runner (HARNESS_PLATFORM=win32 lowercases paths): the home must be all
// lowercase there so the hook scripts still resolve. A real Windows runner has test 5 for this case.
test('win32: an installed shell-form hook on the same node is left as is; on a deleted node it is repointed in shell form', { skip: process.platform === 'win32' }, (t) => {
  const home = path.join('/tmp', `harness-win-${require('node:crypto').randomBytes(6).toString('hex')}`);
  fs.mkdirSync(home);
  t.after(() => cleanupTempHome(home));
  const claudeDir = path.join(home, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  const winNode = 'C:/Program Files/nodejs/node.exe';
  const rawShared = fs.readFileSync(path.join(repoDir, 'settings', 'claude-settings.shared.json'), 'utf8');
  const settingsPath = path.join(claudeDir, 'settings.json');
  const win = (args) => runMergeHooks(home, ['--node', winNode, ...args], { HARNESS_PLATFORM: 'win32' });

  // Same node, shell form, Windows separators and case: nothing to change, no backup.
  const shellForm = rawShared.split('{HOME}').join(home).split('{NODE}').join('c:\\\\program files\\\\nodejs\\\\node.exe');
  fs.writeFileSync(settingsPath, shellForm, 'utf8');
  const same = win([]);
  assert.strictEqual(same.status, 0, same.stderr);
  assert.match(same.stdout, /đã thêm 0 lệnh.*đổi lệnh chạy 0 lệnh/);
  assert.ok(!fs.existsSync(path.join(claudeDir, 'backups')), 'no backup when nothing changed');

  // A deleted node: every hook repointed, each keeping its shell form.
  fs.writeFileSync(settingsPath, rawShared.split('{HOME}').join(home).split('{NODE}').join('C:/old/node-v1/node.exe'), 'utf8');
  const moved = win([]);
  assert.strictEqual(moved.status, 0, moved.stderr);
  assert.match(moved.stdout, new RegExp(`đổi lệnh chạy ${sharedHooks().length} lệnh, gỡ 0 lệnh`));
  const hooks = Object.values(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).hooks).flat().flatMap((g) => g.hooks);
  for (const h of hooks) {
    assert.strictEqual(h.args, undefined, 'shell form kept');
    assert.ok(h.command.startsWith(`"${winNode}" `), h.command);
  }

  // Args form (what a Windows install writes) on a deleted node: only `command` moves.
  const argsSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const first = Object.values(argsSettings.hooks).flat()[0].hooks[0];
  const script = splitScript(first.command);
  first.command = 'C:/old/node-v1/node.exe';
  first.args = [script];
  fs.writeFileSync(settingsPath, JSON.stringify(argsSettings, null, 2));
  const argsRun = win([]);
  assert.match(argsRun.stdout, /đổi lệnh chạy 1 lệnh/);
  const firstAfter = Object.values(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).hooks).flat()[0].hooks[0];
  assert.strictEqual(firstAfter.command, winNode);
  assert.deepStrictEqual(firstAfter.args, [script]);
});

test('12. install gives agy every shared rule (CLAUDE.md, communication-style.md) unchanged under trigger: always_on; second run is idempotent; the bridge sync follows the source', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);

  const rulePath = path.join(home, '.gemini', 'config', 'rules', 'communication-style.md');
  assert.ok(fs.existsSync(rulePath), 'communication-style.md missing in .gemini/config/rules');
  const st = fs.lstatSync(rulePath);
  assert.ok(!st.isSymbolicLink() && st.isFile(), 'agy rule should be a regular file, not a symlink');

  const content = fs.readFileSync(rulePath, 'utf8');
  assert.ok(
    content.startsWith('---\ntrigger: always_on\n---\n<!-- generated by agent-harness install.cjs from core/rules/agent-harness/communication-style.md;'),
    `missing frontmatter/marker:\n${content.slice(0, 200)}`
  );
  // The shared rule names no agent: Agy reads the same text, its name comes from its own AGENTS.md.
  assert.ok(content.includes('**Đã làm:**'));
  assert.ok(!content.includes('**Claude**'));
  assert.ok(!content.includes('**Claude đã làm:**'));
  assert.ok(content.endsWith('\n') && !content.endsWith('\n\n'), 'rendered rule must end with a single newline');

  const { renderAgyRule, installAgyRules, AGY_PORTED_RULES } = require(installScript);
  assert.strictEqual(typeof renderAgyRule, 'function');
  assert.strictEqual(typeof installAgyRules, 'function');
  assert.deepStrictEqual(AGY_PORTED_RULES, ['core/CLAUDE.md']);
  // The text is the source's, byte for byte past agy's front matter: no agent name is rewritten.
  const stripped = renderAgyRule('---\r\npaths: ["*"]\r\n---\r\n\r\nyou are **Claude**, **Đã làm:**\r\n\r\n', 'core/rules/agent-harness/communication-style.md');
  assert.strictEqual(
    stripped,
    '---\ntrigger: always_on\n---\n<!-- generated by agent-harness install.cjs from core/rules/agent-harness/communication-style.md; edit the source: the agy bridge refreshes this copy -->\n\nyou are **Claude**, **Đã làm:**\n'
  );
  const shared = fs.readFileSync(path.join(home, '.gemini', 'config', 'rules', 'CLAUDE.md'), 'utf8');
  assert.ok(shared.endsWith(fs.readFileSync(path.join(repoDir, 'core', 'CLAUDE.md'), 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '\n')), 'agy gets CLAUDE.md as is');

  // Second run: idempotent, no backup created
  const second = runInstall(home);
  assert.strictEqual(second.status, 0, `second install failed: ${second.stderr}`);
  assert.match(second.stdout, /Đã khớp rule agy:/);
  assert.strictEqual(fs.readFileSync(rulePath, 'utf8'), content);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'backups')), 'idempotent run must not create backups');

  // syncAgyRules (run by the agy bridge): a stale generated copy follows the source; a user's own file stays.
  const { syncAgyRules } = require(installScript);
  fs.writeFileSync(rulePath, content.replace('**Đã làm:**', '**OLD**'));
  const own = path.join(home, '.gemini', 'config', 'rules', 'CLAUDE.md');
  fs.writeFileSync(own, 'my own rules\n');
  assert.strictEqual(syncAgyRules(repoDir, home), 1);
  assert.strictEqual(fs.readFileSync(rulePath, 'utf8'), content);
  assert.strictEqual(fs.readFileSync(own, 'utf8'), 'my own rules\n', 'a file the harness did not generate is left');
  assert.strictEqual(syncAgyRules(repoDir, home), 0, 'nothing to do the second time');
});

test('13. agy rules: user file and symlink backed up; outdated generated rule updated without backup; orphan generated rule pruned while user rule kept', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const rulesDir = path.join(home, '.gemini', 'config', 'rules');
  fs.mkdirSync(rulesDir, { recursive: true });
  const rulePath = path.join(rulesDir, 'communication-style.md');
  const customContent = '# User Custom Communication Style\n';
  fs.writeFileSync(rulePath, customContent, 'utf8');

  const orphanPath = path.join(rulesDir, 'retired-harness-rule.md');
  fs.writeFileSync(
    orphanPath,
    '---\ntrigger: always_on\n---\n<!-- generated by agent-harness install.cjs from core/rules/agent-harness/retired.md; edit source and re-run install.cjs -->\n\nold\n',
    'utf8'
  );

  const userRulePath = path.join(rulesDir, 'my-own-rule.md');
  const userRuleContent = '---\ntrigger: always_on\n---\n\n# Keep me\nNote: <!-- generated by agent-harness install.cjs in body only -->\n';
  fs.writeFileSync(userRulePath, userRuleContent, 'utf8');

  const userRuleNoFmPath = path.join(rulesDir, 'my-notes.md');
  const userRuleNoFmContent = '# Personal Notes\nMentions <!-- generated by agent-harness install.cjs in body\n';
  fs.writeFileSync(userRuleNoFmPath, userRuleNoFmContent, 'utf8');

  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);

  const backupsDir = path.join(home, '.claude', 'backups');
  assert.ok(fs.existsSync(backupsDir), 'backup dir must exist for overwritten user rule');
  const backupEntry = fs.readdirSync(backupsDir).find((d) => d.startsWith('harness-install-'));
  assert.ok(backupEntry, 'harness-install backup folder missing');
  const backedUpRule = path.join(backupsDir, backupEntry, '.gemini', 'config', 'rules', 'communication-style.md');
  assert.strictEqual(fs.readFileSync(backedUpRule, 'utf8'), customContent);

  const installed = fs.readFileSync(rulePath, 'utf8');
  assert.ok(installed.includes('**Đã làm:**'));
  assert.ok(!fs.existsSync(orphanPath), 'orphan generated rule should be removed');
  assert.strictEqual(fs.readFileSync(userRulePath, 'utf8'), userRuleContent, 'user rule mentioning marker in body must be kept');
  assert.strictEqual(fs.readFileSync(userRuleNoFmPath, 'utf8'), userRuleNoFmContent, 'user rule without frontmatter mentioning marker must be kept');

  // Outdated generated rule (with marker): overwritten without creating a new backup
  fs.rmSync(backupsDir, { recursive: true, force: true });
  fs.writeFileSync(
    rulePath,
    '---\ntrigger: always_on\n---\n<!-- generated by agent-harness install.cjs from old -->\n\nstale body\n',
    'utf8'
  );
  const updateRes = runInstall(home);
  assert.strictEqual(updateRes.status, 0, `update install failed: ${updateRes.stderr}`);
  assert.strictEqual(fs.readFileSync(rulePath, 'utf8'), installed);
  assert.ok(!fs.existsSync(backupsDir), 'updating an outdated generated rule must not create a backup');

  // Symlink at target: backed up before replacing with rendered regular file
  fs.unlinkSync(rulePath);
  const linkTarget = path.join(home, 'external-rule.md');
  fs.writeFileSync(linkTarget, '# linked\n', 'utf8');
  fs.symlinkSync(linkTarget, rulePath, 'file');
  const symRes = runInstall(home);
  assert.strictEqual(symRes.status, 0, `symlink replace failed: ${symRes.stderr}`);
  assert.ok(!fs.lstatSync(rulePath).isSymbolicLink(), 'symlink should be replaced by regular rendered file');
  assert.ok(fs.existsSync(backupsDir), 'replaced symlink must be backed up');
});

test('14. agy rules --dry-run creates no files on clean home and preserves existing custom/orphan files', (t) => {
  const cleanHome = makeTempHome();
  t.after(() => cleanupTempHome(cleanHome));

  const cleanDry = runInstall(cleanHome, ['--dry-run']);
  assert.strictEqual(cleanDry.status, 0, `dry-run failed: ${cleanDry.stderr}`);
  assert.ok(!fs.existsSync(path.join(cleanHome, '.gemini', 'config', 'rules')), 'dry-run must not create .gemini/config/rules');
  assert.match(cleanDry.stdout, /\[dry-run\] Bơm rule agy:/);

  const populatedHome = makeTempHome();
  t.after(() => cleanupTempHome(populatedHome));
  const rulesDir = path.join(populatedHome, '.gemini', 'config', 'rules');
  fs.mkdirSync(rulesDir, { recursive: true });
  const customRule = path.join(rulesDir, 'communication-style.md');
  fs.writeFileSync(customRule, '# custom\n', 'utf8');
  const orphanRule = path.join(rulesDir, 'old-generated.md');
  fs.writeFileSync(orphanRule, '---\ntrigger: always_on\n---\n<!-- generated by agent-harness install.cjs from old -->\n', 'utf8');

  const popDry = runInstall(populatedHome, ['--dry-run']);
  assert.strictEqual(popDry.status, 0, `populated dry-run failed: ${popDry.stderr}`);
  assert.strictEqual(fs.readFileSync(customRule, 'utf8'), '# custom\n');
  assert.ok(fs.existsSync(orphanRule), 'dry-run must not remove orphan rule');
  assert.ok(!fs.existsSync(path.join(populatedHome, '.claude', 'backups')), 'dry-run must not create backups');
  assert.match(popDry.stdout, /\[dry-run\] Sao lưu:/);
  assert.match(popDry.stdout, /\[dry-run\] Bơm rule agy:/);
  assert.match(popDry.stdout, /\[dry-run\] Gỡ rule agy không còn dùng:/);
});

test('15. agy rules: BOM + empty frontmatter, atomic target preservation on rename failure, tmp cleanup, and EBUSY retry', (t) => {
  const { renderAgyRule, isHarnessGeneratedRule, installAgyRules, renameWithRetry } = require(installScript);

  // BOM + empty frontmatter handling
  const bomEmptyFm = '\uFEFF---\r\n---\r\nyou are **Claude**\n';
  const renderedBom = renderAgyRule(bomEmptyFm, 'core/rules/agent-harness/communication-style.md');
  assert.ok(renderedBom.startsWith('---\ntrigger: always_on\n---\n<!-- generated by agent-harness install.cjs'));
  assert.ok(renderedBom.endsWith('\nyou are **Claude**\n'), 'the text stays as the source wrote it');
  assert.ok(isHarnessGeneratedRule(`\uFEFF${renderedBom}`));
  assert.ok(isHarnessGeneratedRule('---\n---\n<!-- generated by agent-harness install.cjs from x -->\n'));
  assert.ok(!isHarnessGeneratedRule('---\ntrigger: always_on\n---\n\n# User\n<!-- generated by agent-harness install.cjs -->\n'));

  // renameWithRetry retries transient Windows-style errors and cleans up on failure
  const origRename = fs.renameSync;
  t.after(() => { fs.renameSync = origRename; });

  let calls = 0;
  fs.renameSync = () => {
    calls++;
    if (calls < 3) {
      const err = new Error('locked');
      err.code = 'EBUSY';
      throw err;
    }
  };
  renameWithRetry('a', 'b', 4);
  assert.strictEqual(calls, 3);

  // When renameSync fails during installAgyRules, target keeps its original content and tmp is removed
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));
  const rulesDir = path.join(home, '.gemini', 'config', 'rules');
  fs.mkdirSync(rulesDir, { recursive: true });
  const rulePath = path.join(rulesDir, 'communication-style.md');
  fs.writeFileSync(rulePath, '# Keep original on failure\n', 'utf8');
  const backupDir = path.join(home, '.claude', 'backups', 'harness-test');

  fs.renameSync = () => {
    const err = new Error('locked permanently');
    err.code = 'EPERM';
    throw err;
  };
  const log = console.log;
  console.log = () => {};
  try {
    assert.throws(() => installAgyRules(repoDir, home, backupDir, false), /locked permanently/);
  } finally {
    console.log = log;
    fs.renameSync = origRename;
  }

  assert.strictEqual(fs.readFileSync(rulePath, 'utf8'), '# Keep original on failure\n', 'target must remain intact when rename fails');
  assert.strictEqual(fs.readFileSync(path.join(backupDir, '.gemini', 'config', 'rules', 'communication-style.md'), 'utf8'), '# Keep original on failure\n');
  const leftovers = fs.readdirSync(rulesDir).filter((f) => f.endsWith('.harness-tmp'));
  assert.deepStrictEqual(leftovers, [], 'tmpTarget must be cleaned up when rename fails');
});

test('16. legacy .gemini/config/GEMINI.md (file or symlink) is backed up and removed; --dry-run preserves it', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const agyDir = path.join(home, '.gemini', 'config');
  fs.mkdirSync(agyDir, { recursive: true });
  const legacyPath = path.join(agyDir, 'GEMINI.md');
  const legacyContent = '# Old personal GEMINI.md\n';
  fs.writeFileSync(legacyPath, legacyContent, 'utf8');

  const dryRes = runInstall(home, ['--dry-run']);
  assert.strictEqual(dryRes.status, 0, `dry-run failed: ${dryRes.stderr}`);
  assert.strictEqual(fs.readFileSync(legacyPath, 'utf8'), legacyContent, 'dry-run must preserve legacy GEMINI.md');
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'backups')), 'dry-run must not create backups');
  assert.match(dryRes.stdout, /\[dry-run\] Sao lưu:.*GEMINI\.md/);

  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);
  assert.throws(() => fs.lstatSync(legacyPath), /ENOENT/, 'legacy GEMINI.md must be removed after backup');

  const backupsDir = path.join(home, '.claude', 'backups');
  const backupEntry = fs.readdirSync(backupsDir).find((d) => d.startsWith('harness-install-'));
  assert.ok(backupEntry, 'backup folder missing');
  const backedUpLegacy = path.join(backupsDir, backupEntry, '.gemini', 'config', 'GEMINI.md');
  assert.strictEqual(fs.readFileSync(backedUpLegacy, 'utf8'), legacyContent);

  // Symlink at legacy GEMINI.md path is also backed up and removed
  fs.rmSync(backupsDir, { recursive: true, force: true });
  const linkTarget = path.join(home, 'external-gemini.md');
  fs.writeFileSync(linkTarget, '# linked gemini\n', 'utf8');
  fs.symlinkSync(linkTarget, legacyPath, 'file');

  const symRes = runInstall(home);
  assert.strictEqual(symRes.status, 0, `symlink retire failed: ${symRes.stderr}`);
  assert.throws(() => fs.lstatSync(legacyPath), /ENOENT/, 'legacy GEMINI.md symlink must be removed');
  const symBackupEntry = fs.readdirSync(backupsDir).find((d) => d.startsWith('harness-install-'));
  assert.ok(symBackupEntry, 'backup folder missing for symlink');
  assert.ok(fs.lstatSync(path.join(backupsDir, symBackupEntry, '.gemini', 'config', 'GEMINI.md')).isSymbolicLink());
});

test('17. agy mine rules: deleting a file from rules/mine prunes orphaned mine-*.md; user rule without marker is kept; symlinks/dirs handled safely', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const mineDir = path.join(home, '.claude', 'rules', 'mine');
  fs.mkdirSync(mineDir, { recursive: true });
  const extraMine = path.join(mineDir, 'extra.md');
  fs.writeFileSync(extraMine, '# Extra rule\n', 'utf8');

  // Symlink to a regular .md file in rules/mine is ported; subdir or broken symlink named *.md is ignored
  const linkedSource = path.join(home, 'linked-mine-source.md');
  fs.writeFileSync(linkedSource, '# Linked rule\n', 'utf8');
  fs.symlinkSync(linkedSource, path.join(mineDir, 'linked.md'), 'file');
  fs.mkdirSync(path.join(mineDir, 'subdir.md'));
  fs.symlinkSync(path.join(home, 'does-not-exist.md'), path.join(mineDir, 'broken.md'), 'file');

  const firstRes = runInstall(home);
  assert.strictEqual(firstRes.status, 0, `first install failed: ${firstRes.stderr}`);

  const agyRulesDir = path.join(home, '.gemini', 'config', 'rules');
  assert.ok(fs.existsSync(path.join(agyRulesDir, 'mine-extra.md')), 'mine-extra.md should be created');
  assert.ok(fs.existsSync(path.join(agyRulesDir, 'mine-linked.md')), 'mine-linked.md should be created from symlinked file');
  assert.ok(!fs.existsSync(path.join(agyRulesDir, 'mine-subdir.md')), 'directory ending in .md must be skipped');
  assert.ok(!fs.existsSync(path.join(agyRulesDir, 'mine-broken.md')), 'broken symlink must be skipped');

  // User's own rule (even starting with mine-) without generated marker must be preserved
  const userCustom = path.join(agyRulesDir, 'my-custom.md');
  const userMinePrefix = path.join(agyRulesDir, 'mine-custom.md');
  fs.writeFileSync(userCustom, '# Keep user rule\n', 'utf8');
  fs.writeFileSync(userMinePrefix, '# Keep user mine-prefixed rule\n', 'utf8');

  // Delete extra.md and rerun
  fs.unlinkSync(extraMine);
  const secondRes = runInstall(home);
  assert.strictEqual(secondRes.status, 0, `second install failed: ${secondRes.stderr}`);

  assert.ok(!fs.existsSync(path.join(agyRulesDir, 'mine-extra.md')), 'orphaned mine-extra.md must be pruned');
  assert.ok(fs.existsSync(path.join(agyRulesDir, 'mine-identities.md')), 'active mine-identities.md kept');
  assert.strictEqual(fs.readFileSync(userCustom, 'utf8'), '# Keep user rule\n');
  assert.strictEqual(fs.readFileSync(userMinePrefix, 'utf8'), '# Keep user mine-prefixed rule\n');

  // Case-only rename on APFS/NTFS (foo.md -> Foo.md) must not prune the overwritten file
  const fooLower = path.join(mineDir, 'foo.md');
  const fooUpper = path.join(mineDir, 'Foo.md');
  fs.writeFileSync(fooLower, '# version 1\n', 'utf8');
  assert.strictEqual(runInstall(home).status, 0);
  fs.renameSync(fooLower, fooUpper);
  fs.writeFileSync(fooUpper, '# version 2\n', 'utf8');
  assert.strictEqual(runInstall(home).status, 0);
  const fooRules = fs.readdirSync(agyRulesDir).filter((f) => f.toLowerCase() === 'mine-foo.md');
  assert.strictEqual(fooRules.length, 1, 'renamed case-only rule must still exist');
  const fooContent = fs.readFileSync(path.join(agyRulesDir, fooRules[0]), 'utf8');
  assert.ok(fooContent.includes('# version 2\n'), 'case-only renamed rule must hold updated content');
});

test('18. renderAgyMineRule rewrites relative knowledge/<file>.md without double-prefixing or touching bare knowledge/', () => {
  const { renderAgyRule, renderAgyMineRule, retireLegacyAgyGeminiMd, AGY_MINE_PREFIX } = require(installScript);
  assert.strictEqual(AGY_MINE_PREFIX, 'mine-');
  assert.strictEqual(typeof renderAgyMineRule, 'function');
  assert.strictEqual(typeof retireLegacyAgyGeminiMd, 'function');

  const input = [
    '\uFEFF---',
    'paths: ["*"]',
    '---',
    '',
    '→ knowledge/orca.md',
    'Subdir: knowledge/sub/orca.md và `knowledge/aws/bedrock.md` và knowledge/README.MD',
    'Anchor: knowledge/orca.md#section',
    'Mở `knowledge/deploy-v2_prod.md` khi deploy',
    'Không đổi suffix: knowledge/foo.md.bak',
    'Không đổi Unicode prefix: đknowledge/orca.md',
    'Đã có tiền tố: ~/.claude/knowledge/orca.md và docs/knowledge/guide.md và my-knowledge/a.md',
    'Thư mục `knowledge/` của repo giữ nguyên, còn knowledge/ trong câu cũng giữ nguyên',
    'you are **Claude**, = Claude\'s, **Claude đã làm:**',
    '',
  ].join('\r\n');

  const rendered = renderAgyMineRule(input, 'knowledge-index.md');
  assert.strictEqual(
    rendered,
    [
      '---',
      'trigger: always_on',
      '---',
      '<!-- generated by agent-harness install.cjs from ~/.claude/rules/mine/knowledge-index.md; edit the source: the agy bridge refreshes this copy -->',
      '',
      '→ ~/.claude/knowledge/orca.md',
      'Subdir: ~/.claude/knowledge/sub/orca.md và `~/.claude/knowledge/aws/bedrock.md` và ~/.claude/knowledge/README.MD',
      'Anchor: ~/.claude/knowledge/orca.md#section',
      'Mở `~/.claude/knowledge/deploy-v2_prod.md` khi deploy',
      'Không đổi suffix: knowledge/foo.md.bak',
      'Không đổi Unicode prefix: đknowledge/orca.md',
      'Đã có tiền tố: ~/.claude/knowledge/orca.md và docs/knowledge/guide.md và my-knowledge/a.md',
      'Thư mục `knowledge/` của repo giữ nguyên, còn knowledge/ trong câu cũng giữ nguyên',
      'you are **Claude**, = Claude\'s, **Claude đã làm:**',
      '',
    ].join('\n')
  );

  // Empty or frontmatter-only source must end with a single trailing newline
  const emptyRendered = renderAgyMineRule('---\npaths: ["*"]\n---\n\n', 'empty.md');
  assert.strictEqual(
    emptyRendered,
    '---\ntrigger: always_on\n---\n<!-- generated by agent-harness install.cjs from ~/.claude/rules/mine/empty.md; edit the source: the agy bridge refreshes this copy -->\n'
  );
  assert.ok(emptyRendered.endsWith('\n') && !emptyRendered.endsWith('\n\n'));
  const emptyShared = renderAgyRule('', 'core/rules/agent-harness/empty.md');
  assert.ok(emptyShared.endsWith('\n') && !emptyShared.endsWith('\n\n'));
});

test('19. agy skills: core/skills/* linked into .gemini/config/skills; Orca/user skills kept; conflicting item backed up; dead links pruned; dry-run touches nothing', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));

  const skillsSrc = path.join(repoDir, 'core', 'skills');
  const expectedSkills = fs.readdirSync(skillsSrc, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(skillsSrc, e.name, 'SKILL.md')))
    .map((e) => e.name)
    .sort();
  assert.ok(expectedSkills.includes('ntv-autopilot'), 'repo must contain ntv-autopilot');

  // Pre-seed Orca skill link, conflicting real dir at ntv-autopilot, and dead harness link
  const agySkillsDir = path.join(home, '.gemini', 'config', 'skills');
  fs.mkdirSync(agySkillsDir, { recursive: true });
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';

  const orcaSkillSrc = path.join(home, '.agents', 'skills', 'orca-cli');
  fs.mkdirSync(orcaSkillSrc, { recursive: true });
  fs.writeFileSync(path.join(orcaSkillSrc, 'SKILL.md'), '---\nname: orca-cli\n---\n', 'utf8');
  fs.symlinkSync(orcaSkillSrc, path.join(agySkillsDir, 'orca-cli'), linkType);

  const conflictDir = path.join(agySkillsDir, 'ntv-autopilot');
  fs.mkdirSync(conflictDir, { recursive: true });
  fs.writeFileSync(path.join(conflictDir, 'custom.txt'), 'custom-content', 'utf8');

  // A dangling link pointing to a deleted skill in repo/core/skills
  const deadLink = path.join(agySkillsDir, 'ntv-deleted-skill');
  fs.symlinkSync(path.join(skillsSrc, 'ntv-deleted-skill'), deadLink, linkType);

  // Dry-run must leave everything untouched
  const dryRes = runInstall(home, ['--dry-run']);
  assert.strictEqual(dryRes.status, 0, `dry-run failed: ${dryRes.stderr}`);
  assert.ok(!fs.lstatSync(conflictDir).isSymbolicLink(), 'dry-run must not replace conflicting dir');
  assert.ok(fs.lstatSync(deadLink).isSymbolicLink(), 'dry-run must not remove dead harness link');
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'backups')), 'dry-run must not create backups');

  // Real install
  const res = runInstall(home);
  assert.strictEqual(res.status, 0, `install failed: ${res.stderr}`);

  for (const name of expectedSkills) {
    const dest = path.join(agySkillsDir, name);
    assert.ok(fs.lstatSync(dest).isSymbolicLink(), `${name} should be a symlink/junction in .gemini/config/skills`);
    assert.strictEqual(
      fs.realpathSync(dest).toLowerCase(),
      fs.realpathSync(path.join(skillsSrc, name)).toLowerCase(),
      `${name} should resolve to repo core/skills/${name}`
    );
  }
  // agy skips a junction in its skills folder (agy 1.5.28): each link must be a directory symlink.
  if (process.platform === 'win32') {
    const dir = child_process.spawnSync('cmd', ['/d', '/c', 'dir', '/AL', agySkillsDir], { encoding: 'utf8' }).stdout;
    for (const name of expectedSkills) assert.match(dir, new RegExp(`<SYMLINKD>\\s+${name} `), dir);
  }

  // Orca skill preserved; dead harness skill link pruned; conflicting dir backed up
  assert.ok(fs.lstatSync(path.join(agySkillsDir, 'orca-cli')).isSymbolicLink(), 'orca-cli skill must be kept');
  assert.strictEqual(
    fs.realpathSync(path.join(agySkillsDir, 'orca-cli')).toLowerCase(),
    fs.realpathSync(orcaSkillSrc).toLowerCase()
  );
  assert.throws(() => fs.lstatSync(deadLink), /ENOENT/, 'dead harness skill link in .gemini/config/skills must be pruned');

  const backupsDir = path.join(home, '.claude', 'backups');
  const backupEntry = fs.readdirSync(backupsDir).find((d) => d.startsWith('harness-install-'));
  assert.ok(backupEntry, 'backup folder missing for conflicting agy skill');
  const backedUpFile = path.join(backupsDir, backupEntry, '.gemini', 'config', 'skills', 'ntv-autopilot', 'custom.txt');
  assert.strictEqual(fs.readFileSync(backedUpFile, 'utf8'), 'custom-content');

  // Second run is idempotent with no new backup
  fs.rmSync(backupsDir, { recursive: true, force: true });
  const secondRes = runInstall(home);
  assert.strictEqual(secondRes.status, 0, `second install failed: ${secondRes.stderr}`);
  assert.ok(!fs.existsSync(backupsDir), 'second run must not create backups');

  // Leftover skill folder without SKILL.md (macOS .DS_Store case) is also pruned in agy targetDir
  const { installSkills } = require(installScript);
  const customSkillsSrc = path.join(home, 'custom-skills-src');
  fs.mkdirSync(path.join(customSkillsSrc, 'removed-ds'), { recursive: true });
  fs.writeFileSync(path.join(customSkillsSrc, 'removed-ds', '.DS_Store'), 'x');
  const agyAltTarget = path.join(home, 'alt-agy-skills');
  fs.mkdirSync(agyAltTarget, { recursive: true });
  fs.symlinkSync(path.join(customSkillsSrc, 'removed-ds'), path.join(agyAltTarget, 'removed-ds'), linkType);
  const log = console.log;
  console.log = () => {};
  try {
    installSkills(customSkillsSrc, home, path.join(home, 'bkp'), false, agyAltTarget);
  } finally { console.log = log; }
  assert.throws(() => fs.lstatSync(path.join(agyAltTarget, 'removed-ds')), /ENOENT/, 'link to skill folder lacking SKILL.md must be pruned');
});

function splitScript(command) {
  return command.match(/"([^"]+\.cjs)"/)[1];
}

test('19. upgrade: the dropped session-notes hook leaves the installed settings, session-end comes in, and the dead session-notes.md link goes', (t) => {
  const home = makeTempHome();
  t.after(() => cleanupTempHome(home));
  const settings = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  const old = `node "${path.join(home, '.claude', 'hooks', 'session-notes.cjs').split(path.sep).join('/')}"`;
  fs.writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: [{ matcher: '*', hooks: [{ type: 'command', command: old }] }] } }, null, 2));
  const dead = path.join(home, '.claude', 'rules', 'agent-harness', 'session-notes.md');
  fs.mkdirSync(path.dirname(dead), { recursive: true });
  fs.symlinkSync(path.join(repoDir, 'core', 'rules', 'agent-harness', 'session-notes.md'), dead, 'file');
  const res = runInstall(home);
  assert.strictEqual(res.status, 0, res.stderr);
  const after = fs.readFileSync(settings, 'utf8');
  assert.ok(!after.includes('session-notes.cjs'), 'the dropped hook is removed');
  assert.ok(after.includes('session-end.cjs'), 'session-end is registered');
  assert.throws(() => fs.lstatSync(dead), /ENOENT/, 'the dead rule link is pruned');
});
