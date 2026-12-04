'use strict';

/**
 * secret-paths.cjs - which paths hold secrets, for secret-file-guard and the agy bridge, on any
 * machine (no AgentKit needed). `checkPrivacy({ toolName, toolInput })` answers the shape both read:
 * `{ blocked, filePath, accesses: [{ filePath }], uninspectable, reason }`.
 * - A secret path: a dotenv (`.env`, `.env.local`, `prod.env`), a file under or named `credentials`,
 *   `secret.yml`/`secrets.yaml`, a `.pem`/`.key` file, an `id_rsa`/`id_ed25519` key; also a dotenv's
 *   NTFS stream (`.env::$DATA`) and its Windows short name (`ENV~1`). Never a sample: a name ending
 *   in `.example`, `.sample` or `.template`.
 * - A tool with a path (`file_path`, `path`, `pattern`): that path.
 * - A shell command (Bash, PowerShell): every word naming a dotenv, in every command it runs
 *   (`$(…)`, `bash -c`, `eval`, a heredoc fed to a shell, `pwsh -c`, `cmd /c`, a decoded
 *   `-EncodedCommand`). Which words a command prints is secret-file-guard's call, not this file's.
 *   A command nested past 8 levels, or an encoded one that does not decode, cannot be read: it is
 *   blocked as `uninspectable`.
 */

const path = require('path');
const { commands, innerScript, dropHeredocs } = require('./shell-words.cjs');

const SAMPLE = /\.(example|sample|template)$/i;
// Matched against the file name and against the whole path.
const SECRET = [
  /^\.env$/, /^\.env\./, /\.env$/, /\/\.env\./, /credentials/i, /secrets?\.ya?ml$/i, /\.pem$/i, /\.key$/i, /id_rsa/, /id_ed25519/,
];
const SHORT_DOTENV = /^env[^~./]{0,3}~\d+(\.[^./]{0,3})?$/i;
const MAX_DEPTH = 8;

function normalize(p) {
  let s = String(p || '').trim().replace(/^APPROVED:/, '').replace(/\\/g, '/');
  try { s = decodeURIComponent(s); } catch { /* keep as typed */ }
  return s;
}

// True when the path names a secret file.
function isSecretPath(p) {
  const s = normalize(p);
  // A name never holds `:`, so each side of one is a name: `.env::$DATA` and `.env:Zone.Identifier` are
  // NTFS streams of `.env`, `HEAD:.env` and `-Path:.env` name `.env`, `C:/repo/.env` is on drive C.
  return [s, ...s.split(':')].some((part) => part && oneSecret(part));
}

function oneSecret(clean) {
  const base = path.posix.basename(clean);
  if (!base || SAMPLE.test(base)) return false;
  if (SHORT_DOTENV.test(base)) return true;
  return SECRET.some((re) => re.test(base) || re.test(clean));
}

// The words of a command that name a dotenv (a quoted sentence is one word, so prose mentioning `.env` is none).
// A glob over dotenvs (`.env*`) names them too; PowerShell file names ignore case (`.ENV`).
function dotenvWords(words, powershell) {
  return words.filter((w) => {
    const word = powershell ? String(w).toLowerCase() : String(w);
    if (!/\.env/i.test(word) && !SHORT_DOTENV.test(path.posix.basename(word.replace(/\\/g, '/')))) return false;
    return isSecretPath(word) || isSecretPath(word.replace(/\*+$/, '')) || isSecretPath(word.replace(/\*+$/, 'x'));
  });
}

// `pwsh -c '<s>'`, `powershell -Command <s>`, `cmd /c <s>`, `-EncodedCommand <base64>`: the script, or
// { bad } when an encoded one does not decode.
function windowsScript(words) {
  const name = path.basename(String(words[0] || '')).toLowerCase().replace(/\.exe$/, '');
  if (name === 'cmd') {
    const i = words.findIndex((w) => /^\/[ck]$/i.test(w));
    return i > 0 ? words.slice(i + 1).join(' ') : null;
  }
  if (name !== 'pwsh' && name !== 'powershell') return null;
  for (let i = 1; i < words.length; i++) {
    const w = words[i].toLowerCase();
    if (/^-(e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)$/.test(w)) {
      const b64 = words[i + 1] || '';
      if (!/^[A-Za-z0-9+/=]+$/.test(b64)) return { bad: true };
      const text = Buffer.from(b64, 'base64').toString('utf16le');
      return text && !/�/.test(text) ? text : { bad: true };
    }
    if (/^-(c|command)$/.test(w)) return words.slice(i + 1).join(' ');
  }
  return null;
}

// Every simple command a command line runs, through the wrappers above; { uninspectable } past MAX_DEPTH.
function expand(command) {
  const out = [];
  const walk = (text, depth) => {
    if (depth > MAX_DEPTH) return 'a command nested more than 8 levels deep';
    for (const words of commands(text)) {
      out.push(words);
      const inner = innerScript(words);
      const win = inner == null ? windowsScript(words) : null;
      if (win && win.bad) return 'an encoded command that does not decode';
      const script = inner != null ? inner : win;
      if (script != null) {
        const why = walk(script, depth + 1);
        if (why) return why;
      }
    }
    return '';
  };
  const why = walk(command, 0);
  return { words: out, uninspectable: why };
}

function checkPrivacy({ toolName = '', toolInput = {} } = {}) {
  const isShell = toolName === 'Bash' || toolName === 'PowerShell';
  if (isShell) {
    const typed = String(toolInput.command || '');
    // PowerShell has no backslash escape: a `\\` is a path separator.
    // A Windows path in a Bash call (`C:\\repo\\.env`) too: a `\\` before a name character is a separator.
    const command = dropHeredocs(toolName === 'PowerShell' ? typed.replace(/\\/g, '/') : typed.replace(/\\(?=[\w.~-])/g, '/'));
    let run;
    try { run = expand(command); } catch { run = { words: [], uninspectable: 'a command this guard cannot split' }; }
    if (run.uninspectable) {
      return { blocked: true, uninspectable: true, accesses: [], reason: `Command cannot be checked for sensitive file access: ${run.uninspectable}` };
    }
    const found = [...new Set(run.words.flatMap((w) => dotenvWords(w, toolName === 'PowerShell')))];
    return found.length
      ? { blocked: true, filePath: found[0], accesses: found.map((filePath) => ({ filePath })), reason: 'Sensitive file access requires user approval' }
      : { blocked: false };
  }
  const found = [toolInput.file_path, toolInput.path, toolInput.pattern]
    .filter((p) => typeof p === 'string' && p)
    .filter(isSecretPath);
  return found.length
    ? { blocked: true, filePath: found[0], accesses: found.map((filePath) => ({ filePath })), reason: 'Sensitive file access requires user approval' }
    : { blocked: false };
}

module.exports = { checkPrivacy, isSecretPath, windowsScript };
