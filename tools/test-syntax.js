'use strict';

/**
 * Compiles every CommonJS source file without running it.
 *
 * The main-process files cannot be `require()`d under plain Node (they need
 * Electron's runtime), so a syntax error there would otherwise only surface
 * when the packaged app starts. `vm.Script` is the same parser `node --check`
 * uses and finishes in milliseconds.
 *
 *   node tools/test-syntax.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const DIRS = ['src', 'tools'];
const SKIP_DIRS = new Set(['installer', 'node_modules']);

const files = [];

function collect(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collect(path.join(dir, entry.name));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(path.join(dir, entry.name));
    }
  }
}

for (const dir of DIRS) collect(path.join(ROOT, dir));
files.sort();

for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  try {
    new vm.Script(source, { filename: file });
  } catch (err) {
    console.error(`syntax error in ${path.relative(ROOT, file)}`);
    console.error(err.message);
    process.exit(1);
  }
}

console.log(`ok — ${files.length} files compiled`);
