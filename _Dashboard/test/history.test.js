// Earlier versions, conflict copies' names and the addresses a Syncthing key may be sent to.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHistory, hashOf } = require('../lib/history');
const { cleanUrl } = require('../lib/syncthing');
const { conflictOriginal, conflictOf } = require('../changes');

const DAY = 24 * 60 * 60 * 1000;

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'octapu-history-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'data');
  return { dir: path.join(dir, 'history'), root, plan: path.join(root, 'Entity', 'Plan.md') };
}

test('history keeps each version once and reads it back', async (t) => {
  const { dir, root, plan } = scratch(t);
  const history = createHistory(dir, root);
  await history.add(plan, Buffer.from('one'), 'outside');
  await history.add(plan, Buffer.from('one'), 'dashboard');
  await history.add(plan, Buffer.from('two'), 'dashboard', 'Quacken');
  await history.add(plan, Buffer.from('one'), 'outside');
  const versions = await history.versionsOf('Entity/Plan.md');
  assert.deepStrictEqual(versions.map((v) => [v.by, v.user]), [['outside', undefined], ['dashboard', 'Quacken'], ['outside', undefined]]);
  assert.strictEqual(String(await history.read('Entity/Plan.md', hashOf('two'))), 'two');
  assert.strictEqual(await history.read('Entity/Other.md', hashOf('two')), null);
  // A new server carries on from the newest version.
  await createHistory(dir, root).add(plan, Buffer.from('one'), 'outside');
  assert.strictEqual((await history.versionsOf('Entity/Plan.md')).length, 3);
});

test('history skips conflict copies, other files and anything outside the data folder', async (t) => {
  const { dir, root } = scratch(t);
  const history = createHistory(dir, root);
  for (const name of ['Plan.sync-conflict-20261201-101500-ABCDEF7.md', 'song.wav', '../elsewhere.md']) await history.add(path.join(root, name), Buffer.from('x'), 'outside');
  assert.deepStrictEqual(await history.files(), []);
});

test('pruning drops old versions but always keeps the newest', async (t) => {
  const { dir, root, plan } = scratch(t);
  const history = createHistory(dir, root);
  await history.add(plan, Buffer.from('one'), 'outside');
  await history.add(plan, Buffer.from('two'), 'outside');
  await history.prune(Date.now() + 89 * DAY);
  assert.strictEqual((await history.versionsOf('Entity/Plan.md')).length, 2);
  await history.prune(Date.now() + 91 * DAY);
  assert.deepStrictEqual((await history.versionsOf('Entity/Plan.md')).map((v) => v.hash), [hashOf('two')]);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'versions')), [hashOf('two') + '.gz']);
});

test('conflictOriginal names the file a conflict copy is of', () => {
  assert.strictEqual(conflictOriginal('_Projects.sync-conflict-20261201-101500-ABCDEF7.csv'), '_Projects.csv');
  assert.strictEqual(conflictOriginal('Plan.md'), null);
  assert.strictEqual(conflictOf('Plan.md', 'Plan.sync-conflict-20261201-101500-ABCDEF7.md').when, '2026-12-01 10:15:00');
});

test('a Syncthing address has to be on this computer', () => {
  assert.strictEqual(cleanUrl(' http://127.0.0.1:8384/ '), 'http://127.0.0.1:8384');
  assert.strictEqual(cleanUrl('https://localhost:8384'), 'https://localhost:8384');
  ['http://192.168.1.5:8384', 'http://127.0.0.1.example.com', 'http://127.0.0.1@example.com', 'ftp://localhost', '127.0.0.1:8384'].forEach((url) => assert.strictEqual(cleanUrl(url), null));
});
