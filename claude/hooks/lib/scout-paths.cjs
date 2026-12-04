'use strict';

/**
 * scout-paths.cjs - keeps an agent out of heavy folders (dependencies, build output) on any machine
 * (no AgentKit needed). `checkScoutBlock({ toolName, toolInput, options })` answers
 * `{ blocked, isAllowedCommand, path, pattern, reason }`.
 * - Folders: `<claudeDir>/.ckignore` (when it holds a pattern it replaces the defaults below), plus
 *   `<git root>/<projectConfigDirName>/.ckignore`. Gitignore syntax: a bare name matches at any depth,
 *   a name with `/` from the root, `*`, `**`, `?`, a trailing `/`, and `!` to let a path through again.
 * - A tool's `file_path`, `path` and `pattern` are checked. A shell command is read command by command
 *   (`&&`, `|`, `;`, `$(…)`, `bash -c`, a heredoc fed to a shell): a file command (`ls`, `cat`, `find`,
 *   `rm`, PowerShell `gci`/`gc`…) names folders by any argument; any other command only by a word
 *   shaped like a path. Not read: values of exclude flags (`--exclude`, `-path`, `-prune`…), the text
 *   of `echo`/`printf`, the pattern of `grep`/`rg`/`sed`/`awk`/`jq`, and a build, test or install run by
 *   npm, pnpm, yarn or bun, or a virtualenv being made or used.
 * - A `Glob` (or a `pattern`) matching everything of a kind from the top (`**`, `**\/*.ts`, `*.{js,ts}`)
 *   with no folder narrowing it is blocked too.
 * - A command nested past 8 levels, or longer than 100000 characters, is blocked as unreadable.
 */

const fs = require('fs');
const path = require('path');
const { commands, innerScript, program } = require('./shell-words.cjs');
const { windowsScript } = require('./secret-paths.cjs');

const DEFAULT_PATTERNS = ['node_modules', 'dist', 'build', '.next', '.nuxt', '__pycache__', '.venv', 'venv', 'vendor', 'target', '.git', 'coverage'];
const MAX_DEPTH = 8;
const MAX_CHARS = 100000;

const FILE_COMMANDS = new Set([
  'ls', 'cat', 'head', 'tail', 'less', 'more', 'bat', 'rm', 'cp', 'mv', 'find', 'tree', 'du', 'cd', 'pushd', 'stat', 'file',
  'wc', 'touch', 'mkdir', 'rmdir', 'ln', 'chmod', 'chown', 'tar', 'zip', 'unzip', 'rsync', 'open', 'code', 'readlink', 'realpath',
  'diff', 'cmp', 'scp',
]);
// PowerShell's own file commands, read as such only in a PowerShell call.
const PS_FILE_COMMANDS = new Set([
  'gci', 'get-childitem', 'dir', 'ls', 'gc', 'get-content', 'type', 'cat', 'copy-item', 'cpi', 'copy', 'move-item', 'mi', 'move',
  'remove-item', 'ri', 'del', 'rd', 'rm', 'set-location', 'sl', 'cd', 'push-location', 'get-item', 'gi', 'test-path', 'resolve-path',
  'new-item', 'ni', 'out-file', 'set-content', 'add-content', 'select-string', 'sls',
]);
const SEARCH = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack']);
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'sed', 'awk', 'gawk', 'jq', 'select-string', 'sls']);
const TEXT_ONLY = new Set(['echo', 'printf', 'write-host', 'write-output']);
const EXCLUDE_FLAG = /^(--exclude|--exclude-dir|--ignore|--ignore-dir|--skip|--prune|-path|-ipath|-wholename|-iwholename|-regex|-match|-notmatch|-like|-notlike|-replace|--message|--body|--title|--question|--subject|--text|--description)$/;
// A value flag of a pattern command (grep -e PATTERN, rg -g GLOB).
// Options of a search command that take the next word as their value (never its pattern or a folder).
const VALUE_FLAGS = {
  grep: /^(-e|--regexp|-f|--file|-m|--max-count|-A|--after-context|-B|--before-context|-C|--context|--include|--label|-d|--directories|-D|--devices|--binary-files)$/,
  rg: /^(-e|--regexp|-f|--file|-m|--max-count|-A|--after-context|-B|--before-context|-C|--context|-g|--glob|--iglob|-t|--type|-T|--type-not|--type-add|-r|--replace|-M|--max-columns|-d|--max-depth|--maxdepth|-j|--threads|--sort|--sortr|-E|--encoding|--pre|--pre-glob|--max-filesize|--ignore-file|--path-separator|--engine)$/,
  ag: /^(-A|--after|-B|--before|-C|--context|-G|--file-search-regex|--ignore|--depth|-m|--max-count)$/,
  'select-string': /^-(pattern)$/i,
};
VALUE_FLAGS.egrep = VALUE_FLAGS.grep;
VALUE_FLAGS.fgrep = VALUE_FLAGS.grep;
VALUE_FLAGS.ack = VALUE_FLAGS.ag;
VALUE_FLAGS.sls = VALUE_FLAGS['select-string'];
// Its value is the pattern itself: no pattern comes as a plain word after it.
const PATTERN_GIVEN = /^(-e|--regexp|-f|--file|-pattern)$/i;
const NO_VALUE_EXCLUDE = /^-prune$/;
const PKG = /^(npm|pnpm|yarn|bun)$/;
const PKG_RUN = /^(build|test|lint|dev|start|install|ci|add|remove|update|publish|pack|init|create|exec)/;
// Build and language tools: their arguments name output folders they write, not folders to read.
const TOOLS = new Set(['npx', 'pnpx', 'bunx', 'tsc', 'esbuild', 'vite', 'webpack', 'rollup', 'turbo', 'nx', 'jest', 'vitest', 'mocha',
  'eslint', 'prettier', 'go', 'cargo', 'make', 'mvn', 'mvnw', 'gradle', 'gradlew', 'dotnet', 'docker', 'podman', 'kubectl', 'helm',
  'terraform', 'ansible', 'bazel', 'cmake', 'sbt', 'flutter', 'swift', 'ant', 'ninja', 'meson', 'python', 'python3', 'pip', 'pip3',
  'uv', 'deno', 'bundle', 'rake', 'gem', 'php', 'composer', 'ruby', 'mix', 'elixir']);
// A word that is one of these names is a folder whatever the command (`grep -r x node_modules`, `diff dist old`).
const HEAVY_NAMES = new Set(['node_modules', '__pycache__', '.git', 'dist', 'build', '.next', '.nuxt', '.venv', 'venv', 'vendor', 'target', 'coverage']);

// ---------------------------------------------------------------- patterns

function readPatterns(file) {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  } catch {
    return null;
  }
}

function gitRoot(dir) {
  for (let d = path.resolve(dir || process.cwd()); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

function loadPatterns(options = {}) {
  const base = options.ckignorePath || path.join(options.claudeDir || path.join(require('os').homedir(), '.claude'), '.ckignore');
  const own = readPatterns(base);
  let patterns = own && own.length ? own.map((p) => ({ p, file: base })) : DEFAULT_PATTERNS.map((p) => ({ p, file: '(default)' }));
  const root = options.cwd ? gitRoot(options.cwd) : null;
  const project = options.projectCkignorePath || (root ? path.join(root, options.projectConfigDirName || '.claude', '.ckignore') : null);
  if (project && path.resolve(project) !== path.resolve(base)) {
    const more = readPatterns(project);
    if (more) patterns = patterns.concat(more.map((p) => ({ p, file: project })));
  }
  return patterns.map(compile).filter(Boolean);
}

// One gitignore line → { negate, re, source, file }.
function compile({ p, file }) {
  let s = p;
  const negate = s.startsWith('!');
  if (negate) s = s.slice(1);
  s = s.replace(/\\/g, '/');
  if (s.endsWith('/')) s = s.slice(0, -1);
  if (!s) return null;
  const anchored = s.includes('/');
  if (s.startsWith('/')) s = s.slice(1);
  let body = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '*' && s[i + 1] === '*') {
      if (s[i + 2] === '/') { body += '(?:.*/)?'; i += 2; } else { body += '.*'; i += 1; }
    } else if (c === '*') body += '[^/]*';
    else if (c === '?') body += '[^/]';
    else body += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const re = new RegExp(anchored ? `^${body}$` : `(?:^|/)${body}$`, 'i');
  return { negate, re, source: p, file };
}

function normalize(p) {
  let s = String(p || '').trim().replace(/^['"]|['"]$/g, '').replace(/\\/g, '/');
  s = s.replace(/^[A-Za-z]:/, '').replace(/^~(?=\/|$)/, '');
  const parts = s.split('/').filter((seg) => seg && !/^\.+$/.test(seg));
  return parts.join('/');
}

// The rule blocking a path (it or a folder above it), or null.
function blockedBy(p, rules) {
  // A real path is never this deep; past it the rest cannot change which folder it starts in.
  const parts = normalize(p).split('/').filter(Boolean).slice(0, 256);
  for (let i = 1; i <= parts.length; i++) {
    const prefix = parts.slice(0, i).join('/');
    let hit = null;
    for (const r of rules) if (r.re.test(prefix)) hit = r.negate ? null : r;
    if (hit) return hit;
  }
  return null;
}

// ---------------------------------------------------------------- commands

const looksLikePath = (w) => /[/\\]/.test(w) || /^\.{1,2}$/.test(w) || /^[.~]/.test(w);

function allowedRun(words) {
  const w = program(words);
  // As typed: `program` keeps only the command's name, and a tool run from a path (`node_modules/.bin/jest`)
  // is not the build tool the list means.
  const typed = String(words.find((x) => x === w[0] || String(x).replace(/\\/g, '/').endsWith(`/${w[0]}`)) || w[0] || '');
  const first = typed.replace(/\\/g, '/').replace(/^\.\//, '');
  const name = path.basename(first).toLowerCase().replace(/\.(exe|cmd)$/, '');
  if (PKG.test(name)) return w.slice(1).some((x) => PKG_RUN.test(String(x)));
  if (TOOLS.has(name) && !first.includes('/')) return true;
  if (/^py$/.test(name) && w.includes('-m') && w.includes('venv')) return true;
  if (/(^|\/)(\.venv|venv)\/(bin|Scripts)\//.test(first)) return true;
  if (/^python[\d.]*$/.test(name) && w[1] === '-m' && w[2] === 'venv') return true;
  if (name === 'uv' && w[1] === 'venv') return true;
  return name === 'virtualenv';
}

// Words of one simple command that may name a folder.
function candidates(words, powershell) {
  const w = program(words);
  if (w.length === 0) return [];
  const name = path.basename(String(w[0])).toLowerCase().replace(/\.exe$/, '');
  const out = [];
  // A program run from a heavy folder (`./node_modules/.bin/jest`) is a path into it.
  const typed = words.find((x) => x === w[0] || String(x).replace(/\\/g, '/').endsWith(`/${w[0]}`));
  if (typed && /[/\\]/.test(typed)) out.push(typed);
  // Redirection targets (`> dist/a`, `2>logs/x`, `< build/in`) are read or written whatever the command.
  for (let i = 0; i < w.length; i++) {
    const m = /^\d*(?:&?>>?|<)(.*)$/.exec(w[i]);
    if (!m) continue;
    if (m[1] && !m[1].startsWith('&')) out.push(m[1]);
    else if (!m[1] && w[i + 1]) out.push(w[i + 1]);
  }
  if (TEXT_ONLY.has(name)) return out;
  const fileCmd = powershell ? PS_FILE_COMMANDS.has(name) || FILE_COMMANDS.has(name) : FILE_COMMANDS.has(name);
  let skipPattern = PATTERN_FIRST.has(name);
  for (let i = 1; i < w.length; i++) {
    const word = w[i];
    if (/^\d*(?:&?>>?|<)$/.test(word)) { i++; continue; }
    if (/^\d*(?:&?>>?|<)/.test(word)) continue;
    if (EXCLUDE_FLAG.test(word) || (VALUE_FLAGS[name] && VALUE_FLAGS[name].test(word))) {
      if (PATTERN_GIVEN.test(word)) skipPattern = false;
      i++;
      continue;
    }
    // Select-String names its files with -Path/-LiteralPath.
    if (/^-(path|literalpath)$/i.test(word) && (name === 'select-string' || name === 'sls')) {
      if (w[i + 1]) out.push(w[i + 1]);
      i++;
      continue;
    }
    if (NO_VALUE_EXCLUDE.test(word)) continue;
    const joined = /^(--?[\w-]+)=(.*)$/.exec(word);
    if (joined) {
      if (!EXCLUDE_FLAG.test(joined[1]) && looksLikePath(joined[2])) out.push(joined[2]);
      continue;
    }
    if (word === '--files' || word === '--type-list') skipPattern = false;
    if (word.startsWith('-')) continue;
    if (skipPattern) { skipPattern = false; continue; }
    if (fileCmd || looksLikePath(word) || (SEARCH.has(name) && HEAVY_NAMES.has(word.replace(/\/+$/, '')))) out.push(word);
  }
  return out;
}

// ---------------------------------------------------------------- broad globs

// Everything of a kind (`**`, `*`, `**/*`, `**/.*`, `*.ts`, `*.{js,ts}`, `**/*.ts`, `**/index.ts`) with no
// folder named before it, searched from the top: no path, `.`, one folder deep, a worktree root, or a
// deeper path through no source folder (`src`, `lib`, `packages`…).
const BROAD = /^(\*\*|\*|\*\*\/\*|\*\*\/\.\*|\*\.\w+|\*\.\{[^}]+\}|\*\*\/\*\.\w+|\*\*\/[^*/]+\.\w+|\*\*\/\*\.\{[^}]+\})$/;
const SOURCE_DIRS = ['src', 'lib', 'app', 'apps', 'packages', 'components', 'pages', 'api', 'server', 'client', 'web', 'mobile',
  'shared', 'common', 'utils', 'helpers', 'services', 'hooks', 'store', 'routes', 'models', 'controllers', 'views', 'tests',
  '__tests__', 'spec'];

function isBroadGlob(pattern, searchPath) {
  const p = String(pattern || '').trim();
  const first = p.split('/')[0];
  if (first && !first.includes('*') && first !== '.') return false;
  if (!BROAD.test(p)) return false;
  if (!searchPath) return true;
  const dir = String(searchPath).replace(/\\/g, '/');
  if (/\/worktrees\/[^/]+\/?$/.test(dir) || /^\.?\/?$/.test(dir)) return true;
  const segs = dir.split('/').filter((x) => x && x !== '.');
  if (segs.length <= 1) return true;
  return !segs.some((x) => SOURCE_DIRS.includes(x));
}

// ---------------------------------------------------------------- entry

function checkScoutBlock({ toolName = '', toolInput = {}, options = {} } = {}) {
  let rules;
  try { rules = loadPatterns(options); } catch { rules = DEFAULT_PATTERNS.map((p) => compile({ p, file: '(default)' })); }
  const hit = (p) => {
    const r = blockedBy(p, rules);
    return r ? { blocked: true, path: p, pattern: r.source, reason: `Path matches blocked pattern: ${r.source}` } : null;
  };

  for (const key of ['file_path', 'path']) {
    const v = toolInput[key];
    if (typeof v === 'string' && v) { const h = hit(v); if (h) return h; }
  }
  if (typeof toolInput.pattern === 'string' && toolInput.pattern) {
    const h = hit(toolInput.pattern.replace(/(\/\*\*)?(\/[^/]*\*[^/]*)?$/, '') || toolInput.pattern);
    if (h) return h;
    if ((toolName === 'Glob' || toolInput.pattern) && options.checkBroadPatterns !== false && isBroadGlob(toolInput.pattern, toolInput.path)) {
      return { blocked: true, isBroadPattern: true, pattern: toolInput.pattern, reason: `Pattern "${toolInput.pattern}" is too broad for this folder` };
    }
  }

  const typed = typeof toolInput.command === 'string' ? toolInput.command : '';
  // PowerShell has no backslash escape, and a Windows path written in a Bash call (`.\\dist\\a.js`) means
  // the same folders: a `\\` before a name character is a path separator.
  const command = toolName === 'PowerShell' ? typed.replace(/\\/g, '/') : typed.replace(/\\(?=[\w.~-])/g, '/');
  if (!command) return { blocked: false };
  if (command.length > MAX_CHARS) return { blocked: true, uninspectable: true, reason: 'Command too long to check' };
  let allAllowed = true;
  let any = false;
  const walk = (text, depth, powershell) => {
    if (depth > MAX_DEPTH) return { blocked: true, uninspectable: true, reason: 'Command nested too deep to check' };
    for (const words of commands(text)) {
      if (words.length === 0) continue;
      any = true;
      const inner = innerScript(words);
      if (inner != null) { const r = walk(inner, depth + 1, powershell); if (r) return r; continue; }
      // `pwsh -c`, `powershell -EncodedCommand`, `cmd /c`: a Windows shell, whose file commands count.
      const win = windowsScript(words);
      if (win && win.bad) return { blocked: true, uninspectable: true, reason: 'An encoded command that does not decode' };
      if (win != null) { const r = walk(win.replace(/\\/g, '/'), depth + 1, true); if (r) return r; continue; }
      if (allowedRun(words)) continue;
      allAllowed = false;
      for (const c of candidates(words, powershell)) {
        // A virtualenv's own programs (`.venv/Scripts/python.exe`) are run, not read.
        if (/(^|[/\\])\.?venv[/\\](bin|Scripts)[/\\]/.test(c)) continue;
        const h = hit(c);
        if (h) return h;
      }
    }
    return null;
  };
  let found;
  try { found = walk(command, 0, toolName === 'PowerShell'); } catch { found = { blocked: true, uninspectable: true, reason: 'Command could not be split to check' }; }
  if (found) return found;
  return any && allAllowed ? { blocked: false, isAllowedCommand: true } : { blocked: false };
}

module.exports = { checkScoutBlock, DEFAULT_PATTERNS };
