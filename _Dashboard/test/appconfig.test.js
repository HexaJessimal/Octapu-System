'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { argValue, hasFlag, dataDirFrom, folderKind, readConfig, writeConfig } = require('../appconfig');

test('arguments: --name value, --name=value and flags', () => {
  assert.equal(argValue(['--port', '4200'], 'port'), '4200');
  assert.equal(argValue(['--data=/tmp/x'], 'data'), '/tmp/x');
  assert.equal(argValue(['--no-open'], 'data'), null);
  assert.equal(hasFlag(['--no-open'], 'no-open'), true);
});

test('the data folder comes from --data, then OCTAPU_DATA, and never from saved settings', () => {
  assert.equal(dataDirFrom(['--data', path.join(os.tmpdir(), 'a')], { OCTAPU_DATA: path.join(os.tmpdir(), 'b') }), path.join(os.tmpdir(), 'a'));
  assert.equal(dataDirFrom([], { OCTAPU_DATA: path.join(os.tmpdir(), 'b') }), path.join(os.tmpdir(), 'b'));
  assert.equal(dataDirFrom([], {}), null);
});

test('folderKind tells an existing setup from a new folder, so nothing is overwritten', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'octapu-kind-'));
  const make = (name, files) => {
    const dir = path.join(base, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const file of files) {
      if (file.endsWith('/')) fs.mkdirSync(path.join(dir, file), { recursive: true });
      else fs.writeFileSync(path.join(dir, file), '');
    }
    return dir;
  };
  try {
    assert.equal(folderKind(path.join(base, 'missing')), 'empty');
    assert.equal(folderKind(make('empty', ['.stfolder/'])), 'empty');
    assert.equal(folderKind(make('setup', ['entities.csv', 'Label/'])), 'entities');
    assert.equal(folderKind(make('one', ['_Options/', 'Projects/'])), 'single');
    assert.equal(folderKind(make('other', ['notes.txt'])), 'other');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('settings are read back as written, and a missing or broken file reads as none', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'octapu-config-'));
  const file = path.join(dir, 'sub', 'config.json');
  try {
    assert.deepEqual(readConfig(file), {});
    writeConfig({ dataDir: '/data' }, file);
    assert.deepEqual(readConfig(file), { dataDir: '/data' });
    fs.writeFileSync(file, '{ not json');
    assert.deepEqual(readConfig(file), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
