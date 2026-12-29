'use strict';
// Compare the managed parts only. Never print settings, arguments or paths.
const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const shared = require('../settings/claude-settings.shared.json');

function registrations(settings) {
  const entries = [];
  for (const [event, groups] of Object.entries(settings.hooks || {})) {
    for (const group of groups) {
      for (const hook of group.hooks || []) {
        if (hook.type !== 'command') continue;
        const command = [hook.command, ...(hook.args || [])].join(' ').replaceAll('\\', '/');
        const file = command.match(/\/hooks\/([\w-]+\.cjs)(?=["'\s]|$)/)?.[1];
        if (file) entries.push([event, group.matcher || '', file].join(' '));
      }
    }
  }
  return entries;
}

function differences(settings) {
  const have = registrations(settings);
  const missing = registrations(shared).filter(entry => !have.includes(entry));
  if (settings.disableAllHooks) missing.push('disableAllHooks');
  if (!isDeepStrictEqual(shared.autoMode, settings.autoMode)) missing.push('autoMode');
  return missing;
}

module.exports = { differences };

if (require.main === module) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('Usage: node tools/check-claude-profile.cjs <settings.json> [...]');
    process.exitCode = 2;
  }
  files.forEach((file, i) => {
    try {
      const result = differences(JSON.parse(fs.readFileSync(file, 'utf8')));
      console.log(i + 1, result.length ? result.join(', ') : 'OK');
      if (result.length) process.exitCode = 1;
    } catch {
      console.error(i + 1, 'Cannot check profile');
      process.exitCode = 1;
    }
  });
}
