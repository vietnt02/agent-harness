'use strict';
/**
 * tests/lib/isolated-temp.cjs - required first by every test file that runs hooks: os.tmpdir() of the test
 * process, and of every hook it spawns, becomes a fresh dir removed when the file ends. No test then writes
 * the temp dir live sessions share (block-once memory, agy hook state). Required before any hook module,
 * since some fix their dir when loaded.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { after } = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-tests-'));
for (const k of ['TMPDIR', 'TEMP', 'TMP']) process.env[k] = dir;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

module.exports = dir;
