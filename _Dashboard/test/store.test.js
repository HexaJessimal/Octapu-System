// Safe writes, and the table of renamed files and folders.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeFileSafely, cleanDependencies, SWITCH_OPTIONS, NETWORKING, isNetworkingField, eventProgress, oldBookingStatus } = require('../lib/store');
const { parseEntries } = require('../document-edits');
const { waitingRenames } = require('../lib/renames');
const { dataPaths } = require('../lib/context');

test('writeFileSafely tries the rename again while the file is busy', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'octapu-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'note.txt');
  fs.writeFileSync(file, 'before');
  const rename = fs.promises.rename;
  let failures = 2;
  t.after(() => (fs.promises.rename = rename));
  fs.promises.rename = (...args) => {
    if (failures-- > 0) return Promise.reject(Object.assign(new Error('busy'), { code: 'EPERM' }));
    return rename(...args);
  };
  await writeFileSafely(file, 'after');
  assert.equal(fs.readFileSync(file, 'utf8'), 'after');
  assert.equal(failures, -1, 'it took a third attempt');
  assert.deepEqual(fs.readdirSync(dir), ['note.txt'], 'no temp file is left behind');
});

test('writeFileSafely gives up on other errors and removes its temp file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'octapu-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'note.txt');
  fs.writeFileSync(file, 'before');
  const rename = fs.promises.rename;
  t.after(() => (fs.promises.rename = rename));
  fs.promises.rename = () => Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' }));
  await assert.rejects(writeFileSafely(file, 'after'), /gone/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'before');
  assert.deepEqual(fs.readdirSync(dir), ['note.txt']);
});

test('old names are never read, only listed while waiting to be renamed', () => {
  const root = path.resolve('/x');
  const paths = dataPaths(root);
  assert.equal(path.basename(paths.OPTIONS_DIR), '_Options');
  assert.equal(path.basename(paths.TENTACLE_DIR), '_Tentacles');
  const has = (...names) => (full) => names.includes(path.relative(root, full).split(path.sep).join('/'));
  const keys = (exists) => waitingRenames(root, paths, exists).map((rule) => rule.key);
  assert.deepEqual(keys(has('_Labels')), ['options']);
  assert.deepEqual(keys(has('_Labels', '_Options')), [], 'both there is an error for Core files, not a rename');
  assert.deepEqual(keys(has('_Networking/Leads.md', '_Options/Owners.csv')), ['contacts', 'tentacles-file']);
  assert.deepEqual(keys(has()), []);
});

test('cleanDependencies checks each choice and tidies its milestones', () => {
  const choices = [
    { id: 'MUSART First album', name: 'MUSART First album', milestones: ['Write', 'Record', 'Mix'] },
    { id: 'LABEL Old Logo', name: 'LABEL Old Logo (archived)', milestones: [] },
  ];
  assert.deepEqual(cleanDependencies([{ name: 'MUSART First album', milestones: ['mix', 'Nope'] }, { name: 'LABEL Old Logo', milestones: null }], choices), {
    list: [{ name: 'MUSART First album', milestones: ['Mix'] }, { name: 'LABEL Old Logo', milestones: null }],
  });
  // Every milestone ticked is the whole project.
  assert.deepEqual(cleanDependencies([{ name: 'MUSART First album', milestones: ['Write', 'Record', 'Mix'] }], choices), { list: [{ name: 'MUSART First album', milestones: null }] });
  assert.ok(cleanDependencies([{ name: 'Elsewhere', milestones: null }], choices).error);
  assert.ok(cleanDependencies([{ name: 'LABEL Old Logo', milestones: null }, { name: 'LABEL Old Logo', milestones: null }], choices).error);
});

test('the parts of the dashboard that can be hidden are shown unless switched off', () => {
  for (const key of ['CONTACTS', 'EVENTS', 'CATALOGS', 'FINANCEINVENTORY', 'TIMEMANAGEMENT']) assert.equal(SWITCH_OPTIONS[key], 'TRUE', key);
  for (const key of ['SHOWARCHIVED', 'SYNCCONFLICTS', 'MULTIUSER']) assert.equal(SWITCH_OPTIONS[key], 'FALSE', key);
});

test('Booking Status, and what the old Yes/No fields become', () => {
  const event = (fields) => {
    const md = ['## Upcoming', '', '#### Gig', '---', '', ...fields.flatMap((f) => [f, '']), '---'].join('\n');
    return parseEntries(md, 4, isNetworkingField(NETWORKING.events))[0].entries[0];
  };
  const today = '2026-12-02';
  const old = (applied, booked, date) => event([`**Event Date**: ${date}`, `**Application Submitted**: ${applied}`, `**Booking Confirmed**: ${booked}`]);
  assert.equal(oldBookingStatus(old('No', 'No', '2027-01-01'), today), 'Proposed');
  assert.equal(oldBookingStatus(old('Yes', 'No', '2027-01-01'), today), 'Applied');
  assert.equal(oldBookingStatus(old('Yes', 'No', '2026-08-15'), today), 'Declined');
  assert.equal(oldBookingStatus(old('Yes', 'Yes', '2026-08-15'), today), 'Booked');
  // An event of several days is over once its last day has gone.
  assert.equal(oldBookingStatus(old('Yes', 'No', '2026-11-30 to 2026-12-03'), today), 'Applied');
  // Booking Status wins over any old fields still there, and is read in any case; none is Proposed.
  assert.equal(eventProgress(event(['**Booking Status**: declined', '**Booking Confirmed**: Yes']), today), 'declined');
  assert.equal(eventProgress(old('Yes', 'No', '2026-08-15'), today), 'declined');
  assert.equal(eventProgress(event(['**Event Date**: 2027-01-01']), today), 'proposed');
});

test('a hand-typed Event Date is read when working out the old Booking Status', () => {
  const md = ['## Upcoming', '', '#### Gig', '---', '', '**Date**: 11-13.09.26', '', '**Application Submitted**: Yes', '', '**Booking Confirmed**: No', '', '---'].join('\n');
  const entry = parseEntries(md, 4, isNetworkingField(NETWORKING.events))[0].entries[0];
  assert.equal(oldBookingStatus(entry, '2026-12-02'), 'Declined');
});
