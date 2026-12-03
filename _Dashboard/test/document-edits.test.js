// Section review lines, blocks, entries, subtasks and the Task Archive.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const edits = require('../document-edits');
const { stripComments } = require('../todos');

const STATUSES = [
  { name: 'TODO', type: 'UNASSIGNED' },
  { name: 'DONE', type: 'DONE' },
  { name: 'ARCHIVED', type: 'ARCHIVED' },
];

test('sectionMeta reads the review lines straight under a heading', () => {
  const visible = stripComments('## Notes\n**Date Reviewed**: 2026-11-01\n**Flagged for Review**: Yes\ntext');
  assert.deepEqual(edits.sectionMeta(visible, 0), { reviewed: '2026-11-01', flagged: true, taskList: false, reviewedLine: 2, flagLine: 3, taskListLine: null, end: 3 });
  const list = stripComments('## Chores\n**Task List**: Yes\n**Date Reviewed**:\n- [ ] x');
  assert.deepEqual(edits.sectionMeta(list, 0), { reviewed: null, flagged: false, taskList: true, reviewedLine: 3, flagLine: null, taskListLine: 2, end: 3 });
});

test('a block made a task list and back, and removed', () => {
  const md = '# T\n\n## Notes\ntext\n\n## Chores\n- [ ] a\n\n## Last\nbody\n';
  const listed = edits.setSectionTaskList(md, 6, 'Chores', true);
  assert.equal(listed, '# T\n\n## Notes\ntext\n\n## Chores\n**Task List**: Yes\n- [ ] a\n\n## Last\nbody\n');
  assert.deepEqual(
    edits.parseBlocks(listed).map((b) => [b.title, b.taskList, b.body]),
    [['Notes', false, 'text'], ['Chores', true, '- [ ] a'], ['Last', false, 'body']]
  );
  assert.equal(edits.setSectionTaskList(listed, 6, 'Chores', false), md);
  assert.equal(edits.setSectionTaskList(md, 3, 'Notes', true), null, 'Notes keeps its own section');
  assert.equal(edits.setSectionTaskList(md, 6, 'Renamed', true), null);
  assert.equal(edits.removeBlock(md, 6, 'Chores'), '# T\n\n## Notes\ntext\n\n## Last\nbody\n');
  assert.equal(edits.removeBlock(md, 9, 'Last'), '# T\n\n## Notes\ntext\n\n## Chores\n- [ ] a\n');
  assert.equal(edits.markTaskLists(md, ['chores', 'Notes']), listed, 'old TASKLISTS names, never Notes');
});

test('switching project type swaps Milestones and a Tasks task list', () => {
  const md = '# T\n**Project Type:** Milestone\n\n## Milestones\n### M\n- [ ] a\n';
  const ongoing = edits.setProjectType(md, 'Ongoing');
  assert.equal(ongoing, '# T\n**Project Type:** Ongoing\n\n## Tasks\n**Task List**: Yes\n### M\n- [ ] a\n');
  assert.equal(edits.setProjectType(ongoing, 'Milestone'), md);
});

test('flagging and reviewing a section', () => {
  const md = '# T\n\n## Notes\ntext';
  const flagged = edits.setSectionFlag(md, 3, 'Notes', true);
  assert.equal(flagged, '# T\n\n## Notes\n**Date Reviewed**:\n**Flagged for Review**: Yes\ntext');
  assert.deepEqual(edits.flaggedSections(flagged), [{ line: 3, title: 'Notes', level: 2 }]);
  assert.equal(edits.markSectionReviewed(flagged, 3, 'Notes', '2026-11-24'), '# T\n\n## Notes\n**Date Reviewed**: 2026-11-24\ntext');
  assert.equal(edits.setSectionFlag(md, 3, 'Renamed', true), null);
});

test('a block body starts after its review lines, and editing it keeps them', () => {
  const md = '# T\n\n## Notes\n**Date Reviewed**: 2026-11-01\n\nold text\n';
  const block = edits.parseBlocks(md).find((b) => b.title === 'Notes');
  assert.equal(block.body, 'old text');
  assert.equal(block.reviewed, '2026-11-01');
  assert.equal(edits.setBlockBody(md, 3, 'old text', 'new text'), '# T\n\n## Notes\n**Date Reviewed**: 2026-11-01\n\nnew text\n');
});

test('an entry body skips its review lines', () => {
  const md = '# Contacts\n\n## People\n### Sam\n**Flagged for Review**: Yes\n\nGood drummer\n';
  const entry = edits.parseEntries(md, 3)[0].entries[0];
  assert.equal(entry.flagged, true);
  assert.equal(entry.body, 'Good drummer');
});

const MILESTONES = ['# T', '', '## Milestones', '### One', '- [ ] TODO first', '  - [ ] TODO child', '- [ ] TODO second', ''].join('\n');

test('indentRow moves a row and its children in and out', () => {
  const inward = edits.indentRow(MILESTONES, 7, 'second', 'in', STATUSES);
  assert.equal(inward.split('\n')[6], '  - [ ] TODO second');
  assert.equal(edits.indentRow(inward, 7, 'second', 'out', STATUSES), MILESTONES);
  assert.deepEqual(edits.indentRow(MILESTONES, 5, 'first', 'in', STATUSES), { refused: "There's no task above it at the same level to go under." });
  assert.equal(edits.indentRow(MILESTONES, 5, 'changed', 'in', STATUSES), null);
});

test('reorderRow moves a row with its children', () => {
  const out = edits.reorderRow(MILESTONES, 5, 'first', 7, 'second', true, STATUSES);
  assert.deepEqual(out.split('\n').slice(4, 7), ['- [ ] TODO second', '- [ ] TODO first', '  - [ ] TODO child']);
  assert.ok(edits.reorderRow(MILESTONES, 5, 'first', 6, 'child', false, STATUSES).refused);
});

test('addMilestoneItem nests at the requested depth', () => {
  const out = edits.addMilestoneItem(MILESTONES, 4, 'One', 'new', 1);
  assert.equal(out.split('\n')[7], '  - [ ] new');
  assert.equal(edits.addMilestoneItem(MILESTONES, 4, 'One', 'top').split('\n')[7], '- [ ] top');
});

test('deleteRow takes the subtasks and dates with it', () => {
  const md = ['## Tasks', '- [ ] TODO parent', '  SCHEDULED: <2026-12-01 Tue>', '  - [ ] TODO child', '    - [ ] grandchild', '- [ ] TODO next'].join('\n');
  assert.equal(edits.deleteRow(md, 2, 'TODO', 'parent', STATUSES), ['## Tasks', '- [ ] TODO next'].join('\n'));
  assert.equal(edits.deleteRow(md, 2, 'TODO', 'changed', STATUSES), null);
});

test('addEntryTask adds to an entry\'s Tasks, nested or not, and adds the field if missing', () => {
  const isField = (label) => /^(details|tasks)$/i.test(label);
  const md = ['# Contacts', '', '## Contacts', '### Sam', '---', '**Details**', 'Drummer', '', '**Tasks**', '- [ ] TODO call', '---', '### Alex', '---', '**Details**', 'Bass', '---'].join('\n');
  const one = edits.addEntryTask(md, 3, isField, 4, 'Sam', 'send demo', 1);
  assert.deepEqual(one.split('\n').slice(9, 11), ['- [ ] TODO call', '  - [ ] send demo']);
  const two = edits.addEntryTask(md, 3, isField, 12, 'Alex', 'book', 0);
  assert.deepEqual(two.split('\n').slice(13, 18), ['**Details**', 'Bass', '', '**Tasks**', '- [ ] book']);
  assert.equal(edits.addEntryTask(md, 3, isField, 4, 'Renamed', 'x', 0), null);
});

test('takeArchivedRows leaves a marker that counts the tasks taken', () => {
  const md = ['# T', '', '## Milestones', '### One', '- [x] ARCHIVED old', '  CLOSED: [2026-11-01 Sun 10:00]', '- [ ] TODO keep', ''].join('\n');
  const { markdown, rows } = edits.takeArchivedRows(md, STATUSES);
  assert.deepEqual(rows, [{ block: '### One', lines: ['- [x] ARCHIVED old', '  CLOSED: [2026-11-01 Sun 10:00]'] }]);
  assert.equal(markdown, ['# T', '', '## Milestones', '### One', '- [ ] TODO keep', '<!-- 1 task in the Task Archive -->', ''].join('\n'));
  // A second review adds to the same marker.
  const again = edits.takeArchivedRows(markdown.replace('TODO keep', 'ARCHIVED keep').replace('[ ]', '[x]'), STATUSES);
  assert.match(again.markdown, /<!-- 2 tasks in the Task Archive -->/);
});

test('addTaskArchive puts the newest review first', () => {
  const groups = [{ heading: 'LABEL', files: [], projects: [{ title: 'Album', files: [{ file: 'Album.md', rows: [{ block: '### One', lines: ['- [x] ARCHIVED old'] }] }] }] }];
  const first = edits.addTaskArchive(null, '2026-11-01', groups);
  assert.match(first, /^# Task Archive\n\n## Date archived: 2026-11-01/);
  const second = edits.addTaskArchive(first, '2026-11-24', groups);
  assert.ok(second.indexOf('2026-11-24') < second.indexOf('2026-11-01'));
});

test('linkRowToBlock adds a block, or only links to one that exists', () => {
  const md = '# T\n\n## Tasks\n- [ ] TODO plan the tour\n';
  const created = edits.linkRowToBlock(md, 4, 'TODO', 'plan the tour', 'LABEL Tour', STATUSES);
  assert.match(created, /- \[ \] TODO \[\[LABEL Tour#plan the tour\|plan the tour\]\]/);
  assert.match(created, /\n## plan the tour\n/);
  // An existing block is linked by its own title, and no second block is added.
  const withBlock = md + '\n## Plan the Tour\nnotes\n';
  const linked = edits.linkRowToBlock(withBlock, 4, 'TODO', 'plan the tour', 'LABEL Tour', STATUSES, 'Plan the Tour');
  assert.match(linked, /- \[ \] TODO \[\[LABEL Tour#Plan the Tour\|plan the tour\]\]/);
  assert.equal(linked.split('\n## ').length, withBlock.split('\n## ').length);
});

test('insertRow adds a first subtask after the date lines, or a row after the whole task', () => {
  const md = ['## Tasks', '- [ ] TODO parent', '  SCHEDULED: <2026-11-30 Mon>', '  - [ ] TODO older child', '- [ ] TODO next', ''].join('\n');
  const child = edits.insertRow(md, 2, 'parent', 'new child', 'child', STATUSES);
  assert.equal(child.line, 4);
  assert.deepEqual(child.markdown.split('\n').slice(1, 5), ['- [ ] TODO parent', '  SCHEDULED: <2026-11-30 Mon>', '  - [ ] new child', '  - [ ] TODO older child']);
  // The next row goes straight after the new one, at its level.
  const after = edits.insertRow(child.markdown, 4, 'new child', 'second child', 'after', STATUSES);
  assert.equal(after.line, 5);
  assert.equal(after.markdown.split('\n')[4], '  - [ ] second child');
  // A task with nothing under it gets its subtask one step in.
  const first = edits.insertRow(md, 5, 'next', 'only child', 'child', STATUSES);
  assert.equal(first.markdown.split('\n')[5], '  - [ ] only child');
  assert.equal(edits.insertRow(md, 2, 'changed', 'x', 'child', STATUSES), null);
});

test('rowParents finds each row parent and depth, past planning lines', () => {
  const md = [
    '## Milestones',
    '### M',
    '- [ ] TODO parent',
    '  SCHEDULED: <2026-12-01>',
    '  - [ ] child a',
    '    - [ ] grandchild',
    '  - [ ] child b',
    '- [ ] top two',
    '',
    '### N',
    '  - [ ] indented, but the heading cuts it off',
  ].join('\n');
  const found = edits.rowParents(md, [3, 5, 6, 7, 8, 11].map((line) => ({ line })));
  assert.deepEqual(Object.fromEntries(found), {
    3: { parentLine: null, depth: 0 },
    5: { parentLine: 3, depth: 1 },
    6: { parentLine: 5, depth: 2 },
    7: { parentLine: 3, depth: 1 },
    8: { parentLine: null, depth: 0 },
    11: { parentLine: null, depth: 0 },
  });
});

test('focusOutline nests subtasks, and parseFocus still reads every item', () => {
  const outline = new Map([['Label', new Map([['Album', [{ text: 'Record', depth: 0 }, { text: 'Drums', depth: 1 }, { text: 'Bass', depth: 1 }]]])]]);
  const lines = edits.focusOutline(outline);
  assert.deepEqual(lines, ['- Label', '    - Album:', '        - Record', '            - Drums', '            - Bass']);
  assert.deepEqual(edits.parseFocus(lines.join('\n')), [{ tentacle: 'Label', project: 'Album', items: ['Record', 'Drums', 'Bass'] }]);
});

test('a missing ## Leads goes after ## Contacts, and a new lead goes under it', () => {
  const md = '# Contacts\n\n## Contacts\n\n### Coral Reyes\n---\n**Links**\n---\n\n## Notes\nOther things\n';
  const listed = (title) => /^(contacts|leads)$/i.test(title);
  const withLeads = edits.ensureEntrySection(md, 3, 'Leads', listed);
  assert.equal(withLeads, '# Contacts\n\n## Contacts\n\n### Coral Reyes\n---\n**Links**\n---\n\n## Leads\n\n## Notes\nOther things\n');
  assert.equal(edits.ensureEntrySection(withLeads, 3, 'Leads', listed), withLeads);
  const added = edits.addEntry(withLeads, 3, 'Leads', 'Shelly Conch', ['Links']);
  const sections = edits.parseEntries(added, 3);
  assert.deepEqual(sections.map((s) => [s.title, s.entries.map((e) => e.title)]), [['Contacts', ['Coral Reyes']], ['Leads', ['Shelly Conch']], ['Notes', []]]);
});
