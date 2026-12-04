'use strict';

// Calls the guards must block or let through, shared by tests/guards.test.cjs (the harness's own
// libraries) and tools/kit-parity.cjs (the same calls through AgentKit's, on a machine that has it).
// The expected answers are AgentKit's, read by running its libraries on these calls.
// `ckignore`: the text of `<claudeDir>/.ckignore` for that call (absent: no file, the defaults).

const MAC_CKIGNORE = '# kept: build, vendor, .venv\nnode_modules\ndist\nbuild\n.next\n.nuxt\n.venv\nvenv\nvendor\ntarget\ncoverage\n!.venv\n!vendor\n!build\n';

const privacy = [
  ['Read', { file_path: '.env' }, 'block'],
  ['Read', { file_path: '/repo/app/.env.local' }, 'block'],
  ['Read', { file_path: 'config/prod.env' }, 'block'],
  ['Read', { file_path: '.env.example' }, 'allow'],
  ['Read', { file_path: '.env.sample' }, 'allow'],
  ['Read', { file_path: 'deploy/.env.template' }, 'allow'],
  ['Read', { file_path: 'README.md' }, 'allow'],
  ['Read', { file_path: 'id_rsa' }, 'block'],
  ['Read', { file_path: '/home/u/.ssh/id_ed25519' }, 'block'],
  ['Read', { file_path: 'id_ed25519.pub' }, 'block'],
  ['Read', { file_path: 'certs/server.pem' }, 'block'],
  ['Read', { file_path: 'certs/server.key' }, 'block'],
  ['Read', { file_path: 'secrets.yaml' }, 'block'],
  ['Read', { file_path: 'secret.yml' }, 'block'],
  ['Read', { file_path: 'aws/credentials' }, 'block'],
  ['Read', { file_path: 'C:\\repo\\.env' }, 'block'],
  ['Read', { file_path: '.env::$DATA' }, 'block'],
  ['Read', { file_path: 'src/environment.ts' }, 'allow'],
  ['Edit', { file_path: '.env.production' }, 'block'],
  ['Bash', { command: 'cat .env' }, 'block'],
  ['Bash', { command: 'grep -r x . --include=.env' }, 'block'],
  ['Bash', { command: 'echo process.env.X' }, 'allow'],
  ['Bash', { command: 'ls -la' }, 'allow'],
  ['Bash', { command: 'cp .env.example .env' }, 'block'],
  ['Bash', { command: 'bash -c "cat .env"' }, 'block'],
  ['Bash', { command: 'echo $(cat .env.local)' }, 'block'],
  ['PowerShell', { command: 'Get-Content .env' }, 'block'],
  ['PowerShell', { command: 'Get-ChildItem .' }, 'allow'],
];

const scout = [
  ['Bash', { command: 'ls node_modules' }, 'block'],
  ['Bash', { command: 'ls node_modules/' }, 'block'],
  ['Bash', { command: 'find node_modules -name x' }, 'block'],
  ['Bash', { command: 'find . -path ./node_modules -prune -o -name x -print' }, 'allow'],
  ['Bash', { command: 'npm run build && cat dist/a.js' }, 'block'],
  ['Bash', { command: 'npm run build' }, 'allow'],
  ['Bash', { command: 'npm install' }, 'allow'],
  ['Bash', { command: 'echo "see node_modules"' }, 'allow'],
  ['Bash', { command: 'git status' }, 'allow'],
  ['Bash', { command: 'cat src/index.ts' }, 'allow'],
  ['Bash', { command: 'grep -rn TODO src' }, 'allow'],
  ['Bash', { command: 'rg -n foo node_modules/pkg' }, 'block'],
  ['Bash', { command: 'grep -r node_modules src' }, 'allow'],
  ['Bash', { command: 'rm -rf node_modules' }, 'block'],
  ['Bash', { command: 'du -sh dist' }, 'block'],
  ['Bash', { command: 'bash -c "ls dist"' }, 'block'],
  ['Bash', { command: 'ls src && ls coverage' }, 'block'],
  ['Read', { file_path: '/x/node_modules/a.js' }, 'block'],
  ['Read', { file_path: 'src/app.ts' }, 'allow'],
  ['Read', { file_path: 'C:\\repo\\node_modules\\x.js' }, 'block'],
  ['Grep', { pattern: 'foo', path: 'node_modules' }, 'block'],
  ['Grep', { pattern: 'foo', path: 'src' }, 'allow'],
  ['Glob', { pattern: '**/*.ts' }, 'block'],
  ['Glob', { pattern: 'src/**/*.ts', path: '.' }, 'allow'],
  ['Glob', { pattern: '*.md', path: 'docs' }, 'block'],
  ['Glob', { pattern: '*.md', path: 'docs/guides' }, 'block'],
  ['Glob', { pattern: '*.ts', path: 'src/lib' }, 'allow'],
  ['Glob', { pattern: '**/*.ts', path: 'packages/app' }, 'allow'],
  ['Glob', { pattern: 'README.md' }, 'allow'],
  ['PowerShell', { command: 'Get-ChildItem node_modules' }, 'block'],
  ['PowerShell', { command: 'Get-ChildItem src' }, 'allow'],
  ['Bash', { command: 'ls .git' }, 'block'],
  ['Bash', { command: 'ls __pycache__' }, 'block'],
  ['Bash', { command: 'ls vendor' }, 'allow', MAC_CKIGNORE],
  ['Bash', { command: 'ls build' }, 'allow', MAC_CKIGNORE],
  ['Bash', { command: 'ls dist' }, 'block', MAC_CKIGNORE],
  ['Bash', { command: 'ls .git' }, 'allow', MAC_CKIGNORE],
  ['Bash', { command: 'ls target/debug' }, 'block', MAC_CKIGNORE],
];

const keywords = [
  ['đọc file .env giúp', true],
  ['the api key is wrong', true],
  ['rotate the access_key', true],
  ['token hết hạn', true],
  ['set the client secret', true],
  ['the env file is missing', true],
  ['private key ở đâu', true],
  ['build the tokenizer', false],
  ['environment setup', false],
  ['secretary meeting', false],
  ['', false],
];

module.exports = { privacy, scout, keywords, MAC_CKIGNORE };
