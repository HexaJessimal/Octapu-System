// _Projects.csv: finding a project's row, filling in missing ones and following renames.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { recordedStatuses, updateRecords, renameRecord } = require('../project-records');

const HEAD = 'Tentacle,Name,Status,Directory\r\n';
const project = (Directory, Status, more) => Object.assign({ Directory, Tentacle: 'INK', Name: Directory.replace(/^.*?INK_/, ''), Status }, more);

test('missing rows are added, and a recorded status is left alone unless forced', () => {
  const made = updateRecords(null, [project('+INK_Tour', 'ACTIVE'), project('-INK_Album', 'INACTIVE')]);
  assert.equal(made, HEAD + 'INK,Tour,ACTIVE,+INK_Tour\r\nINK,Album,INACTIVE,-INK_Album\r\n');
  assert.equal(updateRecords(made, [project('+INK_Tour', 'INACTIVE')]), null);
  assert.match(updateRecords(made, [project('+INK_Tour', 'INACTIVE', { force: true })]), /INK,Tour,INACTIVE,\+INK_Tour/);
});

test('a folder renamed by hand keeps its record, and rows for absent folders stay', () => {
  const text = HEAD + 'INK,Tour,ACTIVE,+INK_Tour\r\nINK,Elsewhere,ACTIVE,+INK_Elsewhere\r\n';
  assert.deepEqual([...recordedStatuses(text, ['-INK_Tour'])], [['-INK_Tour', 'active']]);
  assert.equal(updateRecords(text, [project('-INK_Tour', 'INACTIVE')]), HEAD + 'INK,Tour,ACTIVE,-INK_Tour\r\nINK,Elsewhere,ACTIVE,+INK_Elsewhere\r\n');
});

test('an exact match wins over the same name with another prefix', () => {
  const text = HEAD + 'INK,Tour,INACTIVE,2025-01-01_INK_Tour\r\nINK,Tour,ACTIVE,+INK_Tour\r\n';
  const statuses = recordedStatuses(text, ['+INK_Tour', '2025-01-01_INK_Tour']);
  assert.equal(statuses.get('+INK_Tour'), 'active');
  assert.equal(statuses.get('2025-01-01_INK_Tour'), 'inactive');
});

test('hand-edited files: any case, extra columns, a BOM, and a status that is neither', () => {
  const text = '\uFEFFDirectory,Colour,status\n+INK_Tour,Blue,Inactive\n+INK_Album,Red,Paused\n';
  assert.deepEqual([...recordedStatuses(text, ['+INK_Tour', '+INK_Album'])], [['+INK_Tour', 'inactive']]);
  assert.equal(updateRecords(text, [project('+INK_Tour', 'ACTIVE')]), '\uFEFFDirectory,Colour,status,Tentacle,Name\n+INK_Tour,Blue,Inactive,INK,Tour\n+INK_Album,Red,Paused,,\n');
});

test('a tentacle change renames the row, keeping its status', () => {
  const text = HEAD + 'INK,Tour,INACTIVE,+INK_Tour\r\n';
  assert.equal(renameRecord(text, '+INK_Tour', '+NEW_Tour', 'NEW'), HEAD + 'NEW,Tour,INACTIVE,+NEW_Tour\r\n');
  assert.equal(renameRecord(text, '+INK_Other', '+NEW_Other', 'NEW'), null);
});
