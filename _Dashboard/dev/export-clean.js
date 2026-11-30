// Copies the app, and nothing of anyone's data, into an empty folder, ready to become a public
// repository:
//   node _Dashboard/dev/export-clean.js <empty folder> [--check word,word]
// It takes _Dashboard (without build output), the README and .gitignore, and puts the release
// workflow where GitHub looks for it. Entity folders, entities.csv, _Images, the Help Guide copy,
// change logs and Syncthing files are never copied. --check lists every copied file that
// mentions any of the words (names, emails), so they can be reviewed before publishing.
'use strict';

const fs = require('fs');
const path = require('path');
const { argValue } = require('../appconfig');

const DASHBOARD_DIR = path.resolve(__dirname, '..');
const MAIN_DIR = path.resolve(DASHBOARD_DIR, '..');

// Never copied, wherever they are: build output, packages, and files that belong to one person.
const SKIP = [/^dist$/i, /^node_modules$/i, /-change\..+\.log$/i, /\.sync-conflict-/i, /^\.st(folder|ignore|versions)$/i, /^sea-prep\.blob$/i];

function copyTree(from, to, copied) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP.some((rule) => rule.test(entry.name))) continue;
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(source, target, copied);
    else {
      fs.copyFileSync(source, target);
      copied.push(target);
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  const target = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--check');
  if (!target) throw new Error('Name an empty folder to export into.');
  const out = path.resolve(target);
  if (out === MAIN_DIR || out.startsWith(MAIN_DIR + path.sep)) throw new Error('Export somewhere outside this folder.');
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(out + ' isn\'t empty.');

  const copied = [];
  copyTree(DASHBOARD_DIR, path.join(out, '_Dashboard'), copied);
  for (const name of ['README.md', '.gitignore']) {
    const source = path.join(MAIN_DIR, name);
    if (fs.existsSync(source)) {
      fs.copyFileSync(source, path.join(out, name));
      copied.push(path.join(out, name));
    }
  }
  const workflow = path.join(DASHBOARD_DIR, 'packaging', 'release.yml');
  if (fs.existsSync(workflow)) {
    fs.mkdirSync(path.join(out, '.github', 'workflows'), { recursive: true });
    fs.copyFileSync(workflow, path.join(out, '.github', 'workflows', 'release.yml'));
  }
  console.log(`Copied ${copied.length} files to ${out}`);

  const words = (argValue(args, 'check') || '').split(',').map((w) => w.trim()).filter(Boolean);
  if (!words.length) return;
  const pattern = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
  const found = copied.filter((file) => /\.(md|js|html|css|csv|json|yml|txt)$/i.test(file) && pattern.test(fs.readFileSync(file, 'utf8')));
  if (found.length) {
    console.log(`\nThese files mention ${words.join(', ')}. Check them before publishing:`);
    found.forEach((file) => console.log('  ' + path.relative(out, file)));
  } else console.log(`\nNo copied file mentions ${words.join(', ')}.`);
}

try {
  main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
