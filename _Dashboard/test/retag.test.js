// Changing a tentacle's ID or name in the text of every file that names it.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { retagLinks, retagDependencies, retagHeadings, renameTitle, renamePlanEntries, retagCsvColumns, retagTentaclesCsv, retagFolderName, retagProject, removeTentacleRow, appendCsvRow } = require('../retag');

test('links to the tentacle, its projects and agenda rules take the new ID', () => {
  const text = 'See [[TIDE]], [[TIDE#Tasks]], [[TIDE|the band]] and [[TIDE Deep Water LP#Record]].\r\n[[TIDEV]] and [[Contacts#TIDE fan]] stay.';
  assert.equal(
    retagLinks(text, 'TIDE', 'SURF'),
    'See [[SURF]], [[SURF#Tasks]], [[SURF|the band]] and [[SURF Deep Water LP#Record]].\r\n[[TIDEV]] and [[Contacts#TIDE fan]] stay.'
  );
  assert.equal(retagLinks('rule,[[REVIEW|TIDE#Deep Water LP]],false', 'TIDE', 'SURF'), 'rule,[[REVIEW|SURF#Deep Water LP]],false');
  assert.equal(retagLinks('rule,[[REVIEW_ALL|Tentacles#TIDE]],false', 'TIDE', 'SURF'), 'rule,[[REVIEW_ALL|Tentacles#SURF]],false');
  // IDs are case-sensitive.
  assert.equal(retagLinks('[[Tide]]', 'TIDE', 'SURF'), '[[Tide]]');
});

test('dependencies on the tentacle projects take the new ID, keeping their milestones', () => {
  const text = '# CORAL Tour\n**Project Dependency**: TIDE Deep Water LP (Mix and master; Release), INK Inkwell Rebrand\n**Notes**: TIDE stays here';
  assert.equal(
    retagDependencies(text, 'TIDE', 'SURF'),
    '# CORAL Tour\n**Project Dependency**: SURF Deep Water LP (Mix and master; Release), INK Inkwell Rebrand\n**Notes**: TIDE stays here'
  );
  const other = '**Project Dependency:** INK Inkwell Rebrand';
  assert.equal(retagDependencies(other, 'TIDE', 'SURF'), other);
});

test('a project title changes once, archive and incubator entries all change', () => {
  assert.equal(retagHeadings('# TIDE Deep Water LP\n## Notes\n# TIDE again', 'TIDE', 'SURF', 1), '# SURF Deep Water LP\n## Notes\n# TIDE again');
  assert.equal(retagHeadings('## TIDE Shallows EP\ntext\n## TIDEV Video\n## TIDE Live', 'TIDE', 'SURF', 2), '## SURF Shallows EP\ntext\n## TIDEV Video\n## SURF Live');
});

test('a tentacle file title and the Plan follow its new name', () => {
  assert.equal(renameTitle('# The Tidepools\r\nbody', 'The Tidepools', 'The Surfpools'), '# The Surfpools\r\nbody');
  assert.equal(renameTitle('# Something else\n# The Tidepools', 'The Tidepools', 'X'), '# Something else\n# The Tidepools');
  const plan = '## 2026-11-27\n- The Tidepools\n    - The Tidepools:\n        - Book the lamp room\n    - The Tidepools Live:';
  assert.equal(renamePlanEntries(plan, 'The Tidepools', 'The Surfpools'), '## 2026-11-27\n- The Surfpools\n    - The Surfpools:\n        - Book the lamp room\n    - The Tidepools Live:');
});

test('a project moved to another tentacle keeps its links, dependencies and agenda rule', () => {
  const from = { name: 'SHOP Merch Restock', id: 'SHOP', title: 'Merch Restock' };
  const to = { name: 'CORAL Merch Restock', id: 'CORAL', title: 'Merch Restock' };
  const text = [
    'See [[SHOP Merch Restock#Order stock]] and [[SHOP Merch Restock|the restock]].',
    '[[SHOP]] and [[SHOP Merch Restock Two]] stay.',
    '**Project Dependency**: SHOP Merch Restock (Order stock), INK Inkwell Rebrand',
  ].join('\n');
  assert.equal(
    retagProject(text, from, to),
    [
      'See [[CORAL Merch Restock#Order stock]] and [[CORAL Merch Restock|the restock]].',
      '[[SHOP]] and [[SHOP Merch Restock Two]] stay.',
      '**Project Dependency**: CORAL Merch Restock (Order stock), INK Inkwell Rebrand',
    ].join('\n')
  );
  assert.equal(retagProject('rule,[[REVIEW|SHOP#Merch Restock]],false', from, to), 'rule,[[REVIEW|CORAL#Merch Restock]],false');
});

test('archiving takes the tentacle row out, and the record gains a row', () => {
  assert.equal(removeTentacleRow('id,Name,Parent\r\nINK,Ink,\r\nSHOP,Shop,INK\r\n', 'SHOP'), 'id,Name,Parent\r\nINK,Ink,\r\n');
  assert.equal(removeTentacleRow('id,Name,Parent\r\nINK,Ink,\r\n', 'SHOP'), null);
  assert.equal(appendCsvRow('id,Name\n', ['SHOP', 'Shop, the']), 'id,Name\nSHOP,"Shop, the"\n');
});

test('spreadsheet columns, Tentacles.csv and project folders take the new ID', () => {
  const products = 'Date Added,Cat ID,Tentacle,Name\r\n2026-01-01,P1,TIDE,Shallows\r\n2026-01-01,P2,CORAL,Lantern\r\n';
  assert.equal(retagCsvColumns(products, ['Tentacle'], 'TIDE', 'SURF'), 'Date Added,Cat ID,Tentacle,Name\r\n2026-01-01,P1,SURF,Shallows\r\n2026-01-01,P2,CORAL,Lantern\r\n');
  assert.equal(retagCsvColumns(products, ['Tentacle'], 'SHOP', 'X'), null);
  assert.equal(retagCsvColumns('Catalog #,Owner\nINK001,The Tidepools\n', ['owner', 'tentacle'], 'The Tidepools', 'The Surfpools'), 'Catalog #,Owner\nINK001,The Surfpools\n');

  const tentacles = 'id,Name,Parent\r\nINK,Inkwell Records,\r\nTIDE,The Tidepools,INK\r\nTIDEV,Tidepools Video Crew,TIDE\r\n';
  assert.equal(
    retagTentaclesCsv(tentacles, 'TIDE', { newId: 'SURF', newName: 'The Surfpools' }),
    'id,Name,Parent\r\nINK,Inkwell Records,\r\nSURF,The Surfpools,INK\r\nTIDEV,Tidepools Video Crew,SURF\r\n'
  );
  assert.equal(retagTentaclesCsv(tentacles, 'NOPE', { newId: 'X', newName: 'X' }), null);

  assert.equal(retagFolderName('+TIDE_Deep_Water_LP', '+', 'TIDE', 'SURF'), '+SURF_Deep_Water_LP');
  assert.equal(retagFolderName('2026-11-17_TIDE_Old', '2026-11-17_', 'TIDE', 'SURF'), '2026-11-17_SURF_Old');
  assert.equal(retagFolderName('+TIDEV_Videos', '+', 'TIDE', 'SURF'), null);
});
