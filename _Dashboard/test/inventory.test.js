// Inventory: editing the CSVs, the figures worked out from them, and Compatibility's checks.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTable, nextId, editInventoryCsv, inventoryFigures, headingProblems, fixHeadings, rowProblems } = require('../inventory');
const { formatMoney, formatQuantity } = require('../public/js/rules');

const FILES = {
  suppliers: 'Date Added,Supplier ID,Name,Links,Notes\r\n2026-07-20,S001,Bob,https://bob.example,\r\n2026-08-14,S002,Sandburger,,\r\n',
  materials: 'Date Added,Mat ID,Name,Supplier,Notes\r\n2026-08-14,M1,Sand Buns,S002,\r\n2026-08-14,M2,Sand Burgers,S002,\r\n',
  products: 'Date Added,Cat ID,Tentacle,Name,Notes\r\n2026-08-14,RLC001,LABEL,Sandburgers,\r\n2026-08-14,RLC002,LABEL,Meal deal,\r\n',
  recipes:
    'Date Added,Recipe ID,Cat ID,Mat Type,Mat ID,Quantity\r\n' +
    '2026-08-14,RP1,RLC001,Material,M1,1\r\n2026-08-14,RP1,RLC001,Material,M2,2\r\n' +
    '2026-08-14,RP2,RLC002,Product,RLC001,2\r\n',
  transactions:
    'Date Added,Transaction ID,Tentacle,Amount,Type,Item,Quantity,Status,Notes\r\n' +
    '2026-08-14,TRA0001,LABEL,4.54,Product,RLC001,-1,Approved,Web order\r\n' +
    '2026-08-14,TRA0001,LABEL,-1.54,,,,Approved,Postage\r\n' +
    '2026-08-10,TRA0002,LABEL,-10.00,Material,M1,10,Approved,Old restock\r\n' +
    '2026-08-15,TRA0003,LABEL,-34.32,Material,M1,20,Pending,Material Restock\r\n' +
    '2026-08-15,TRA0004,LABEL,-5.00,Material,M2,10,Approved,\r\n' +
    '2026-08-15,TRA0005,LABEL,0,Product,RLC001,5,Approved,Made a batch\r\n' +
    '2026-08-16,TRA0006,MUSART,134.32,,,,Approved,Gig Payment\r\n',
};
const TREE = [
  { id: 'LABEL', name: 'Label', parent: null, level: 0 },
  { id: 'MUSART', name: 'Musician', parent: 'LABEL', level: 1 },
];
const TENTACLES = TREE.map((t) => t.id);
const tables = (files = FILES) => Object.fromEntries(Object.entries(files).map(([name, text]) => [name, parseTable(text, name)]));
const edit = (name, body, files = FILES) => editInventoryCsv(files[name], name, body, tables(files), TENTACLES);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('nextId follows the prefix and width the rows use', () => {
  const t = tables();
  assert.equal(nextId('suppliers', t.suppliers), 'S003');
  assert.equal(nextId('materials', t.materials), 'M3');
  assert.equal(nextId('products', t.products), 'RLC003');
  assert.equal(nextId('transactions', t.transactions), 'TRA0007');
  assert.equal(nextId('recipes', parseTable(null, 'recipes')), 'RP1');
});

test('a new row gets the next ID, and an ID in use is refused', () => {
  const added = edit('suppliers', { action: 'add', values: { 'Date Added': '2026-09-01', Name: 'New' } });
  assert.match(added.text, /2026-09-01,S003,New,,\r\n$/);
  assert.match(edit('suppliers', { action: 'add', values: { 'Supplier ID': 's001', Name: 'Again' } }).error, /already in use/);
  assert.match(edit('transactions', { action: 'add', values: { 'Transaction ID': 'TRA0001', Tentacle: 'LABEL', Amount: '1' } }).error, /Add a line/);
});

test('a missing file is written with its headings', () => {
  const { text } = editInventoryCsv(null, 'suppliers', { action: 'add', values: { Name: 'First' } }, tables(), TENTACLES);
  assert.equal(text, 'Date Added,Supplier ID,Name,Links,Notes\r\n,S001,First,,\r\n');
});

test('Add a line keeps the ID and goes after the group', () => {
  const { text } = edit('transactions', { action: 'line', index: 0, id: 'TRA0001', values: { Tentacle: 'label', Amount: '£-2', Status: '' } });
  const rows = parseTable(text, 'transactions').rows;
  assert.deepEqual(rows[2].slice(1, 4), ['TRA0001', 'LABEL', '-2.00']);
  assert.equal(rows[2][7], 'Approved'); // Status's usual value
  assert.equal(rows[3][1], 'TRA0002');
});

test('references, types and quantities are checked', () => {
  const line = (values) => edit('transactions', { action: 'add', values: Object.assign({ Tentacle: 'LABEL', Amount: '-1' }, values) }).error;
  assert.match(line({ Tentacle: 'NOPE' }), /isn't a tentacle/);
  assert.match(line({ Amount: 'lots' }), /Amount needs a number/);
  assert.match(line({ Type: 'Material', Item: 'RLC001', Quantity: '1' }), /RLC001 isn't in Materials/);
  assert.match(line({ Type: 'Material', Item: 'M1' }), /needs a Quantity/);
  assert.match(line({ Item: 'M1', Quantity: '1' }), /Choose a Type/);
  assert.equal(line({ Type: 'material', Item: 'm1', Quantity: '3' }), undefined);
  assert.match(edit('materials', { action: 'add', values: { Name: 'X', Supplier: 'S009' } }).error, /isn't in Suppliers/);
});

test('recipes belong to one product, list each item once and never loop', () => {
  const recipe = (values) => edit('recipes', { action: 'add', values: Object.assign({ 'Mat Type': 'Material', Quantity: '1' }, values) }).error;
  assert.match(recipe({ 'Cat ID': 'RLC001', 'Mat ID': 'M1' }), /already has the recipe RP1/);
  assert.match(edit('recipes', { action: 'line', index: 0, id: 'RP1', values: { 'Cat ID': 'RLC001', 'Mat Type': 'Material', 'Mat ID': 'M1', Quantity: '1' } }).error, /M1 is already in RP1/);
  assert.match(edit('recipes', { action: 'line', index: 0, id: 'RP1', values: { 'Cat ID': 'RLC001', 'Mat Type': 'Product', 'Mat ID': 'RLC002', Quantity: '1' } }).error, /made from RLC001/);
  assert.match(edit('recipes', { action: 'line', index: 0, id: 'RP1', values: { 'Cat ID': 'RLC001', 'Mat Type': 'Material', 'Mat ID': 'M2', Quantity: '0' } }).error, /can't be 0/);
});

test("changing one recipe line's product changes the whole recipe", () => {
  const files = Object.assign({}, FILES, { recipes: FILES.recipes.replace(/2026-08-14,RP2.*\r\n/, '') });
  const { text } = edit('recipes', { action: 'update', index: 1, id: 'RP1', column: 'Cat ID', to: 'RLC002' }, files);
  assert.deepEqual(parseTable(text, 'recipes').rows.map((r) => r[2]), ['RLC002', 'RLC002']);
});

test('a Type and its Item change together', () => {
  const { text } = edit('transactions', { action: 'update', index: 2, id: 'TRA0002', column: 'Type', to: 'Product', more: { Item: 'RLC002', Quantity: '1' } });
  assert.deepEqual(parseTable(text, 'transactions').rows[2].slice(4, 7), ['Product', 'RLC002', '1']);
  assert.match(edit('transactions', { action: 'update', index: 2, id: 'TRA0002', column: 'Type', to: 'Product' }).error, /M1 isn't in Products/);
});

test('a row another table uses keeps its ID and can\'t be deleted', () => {
  assert.match(edit('suppliers', { action: 'delete', index: 1, id: 'S002' }).error, /used by 2 materials/);
  assert.match(edit('materials', { action: 'delete', index: 0, id: 'M1' }).error, /1 recipe line using it and 2 transaction lines/);
  assert.match(edit('materials', { action: 'update', index: 0, id: 'M1', column: 'Mat ID', to: 'M9' }).error, /can't change/);
  assert.ok(edit('suppliers', { action: 'delete', index: 0, id: 'S001' }).text);
  assert.equal(edit('suppliers', { action: 'delete', index: 0, id: 'S002' }).code, 409); // the row moved
  // One line of a transaction goes on its own.
  const rest = parseTable(edit('transactions', { action: 'delete', index: 1, id: 'TRA0001' }).text, 'transactions').rows;
  assert.deepEqual(rest.map((r) => r[1]), ['TRA0001', 'TRA0002', 'TRA0003', 'TRA0004', 'TRA0005', 'TRA0006']);
  assert.equal(rest[0][8], 'Web order');
});

test('figures: materials cost what their latest order did', () => {
  const { materials } = inventoryFigures(tables(), TREE);
  const m1 = materials.find((m) => m.id === 'M1');
  assert.equal(m1.lastSpend, 34.32);
  assert.equal(m1.lastQuantity, 20);
  close(m1.unitCost, 34.32 / 20);
  assert.equal(m1.stock, 10); // the pending order hasn't arrived
  assert.equal(m1.onOrder, 20);
  close(materials.find((m) => m.id === 'M2').unitCost, 0.5);
});

test('figures: products cost their recipe, and count what was made and sold', () => {
  const { products } = inventoryFigures(tables(), TREE);
  const burger = products.find((p) => p.id === 'RLC001');
  close(burger.unitCost, 1.716 + 2 * 0.5);
  assert.equal(burger.incomplete, false);
  assert.equal(burger.produced, 5);
  assert.equal(burger.sold, 1);
  assert.equal(burger.stock, 4);
  assert.equal(burger.income, 4.54);
  close(burger.materialSpend, 5 * 2.716);
  close(products.find((p) => p.id === 'RLC002').unitCost, 2 * 2.716); // made from another product
  const noCost = inventoryFigures(tables(Object.assign({}, FILES, { transactions: FILES.transactions.replace(/.*Material,M2.*\r\n/, '') })), TREE);
  assert.equal(noCost.products[0].incomplete, true);
});

test('figures: money in and out, by tentacle and with sub-tentacles', () => {
  const { totals, tentacles } = inventoryFigures(tables(), TREE);
  close(totals.in, 4.54 + 134.32);
  close(totals.out, 1.54 + 10 + 5);
  close(totals.pendingOut, 34.32);
  const label = tentacles.find((t) => t.id === 'LABEL');
  close(label.health, 4.54 - 16.54);
  close(label.total, 4.54 - 16.54 + 134.32);
  close(tentacles.find((t) => t.id === 'MUSART').health, 134.32);
});

test('figures: health over time, overall and by tentacle, from Approved lines', () => {
  const { history } = inventoryFigures(tables(), TREE);
  assert.deepEqual(history.dates, ['2026-08-10', '2026-08-14', '2026-08-15', '2026-08-16']);
  assert.deepEqual(history.overall, [-10, -7, -12, 122.32]);
  assert.deepEqual(history.months, [{ month: '2026-08', in: 138.86, out: 16.54 }]);
  // Months between are listed even when empty.
  const later = inventoryFigures(tables(Object.assign({}, FILES, { transactions: FILES.transactions + '2026-10-02,TRA0007,LABEL,-3,,,,Approved,\r\n' })), TREE).history;
  assert.deepEqual(later.months.map((m) => [m.month, m.in, m.out]), [['2026-08', 138.86, 16.54], ['2026-09', 0, 0], ['2026-10', 0, 3]]);
  assert.deepEqual(history.tentacles.map((t) => [t.id, t.health]), [
    ['LABEL', [-10, -7, -12, -12]],
    ['MUSART', [0, 0, 0, 134.32]],
  ]);
});

test('Compatibility: old headings are named and fixed, and Direction becomes signed amounts', () => {
  const old = 'Date Added,Transaction ID,Entity,Direction,Amount,Type,Item,Quantity,Notes\r\n2026-08-14,TRA0001,LABEL,Out,1.54,,,,Postage\r\n2026-08-14,TRA0002,LABEL,In,4.00,,,,Sale\r\n';
  const problems = headingProblems(parseTable(old, 'transactions').columns, 'transactions').map((p) => p.text);
  assert.equal(problems.length, 3);
  assert.match(problems[0], /Entity column should be called Tentacle/);
  assert.equal(
    fixHeadings(old, 'transactions'),
    'Date Added,Transaction ID,Tentacle,Amount,Type,Item,Quantity,Status,Notes\r\n2026-08-14,TRA0001,LABEL,-1.54,,,,Approved,Postage\r\n2026-08-14,TRA0002,LABEL,4.00,,,,Approved,Sale\r\n'
  );
});

test('Compatibility: rows that break the rules, and amounts whose sign looks wrong', () => {
  const files = Object.assign({}, FILES, {
    materials: FILES.materials + '2026-08-14,M1,Again,S009,\r\n',
    transactions: FILES.transactions + '2026-08-20,TRA0007,LABEL,20,Material,M2,5,Approved,\r\n',
  });
  const problems = rowProblems(tables(files), TENTACLES);
  assert.ok(problems.materials.some((p) => /M1 is on more than one row/.test(p)));
  assert.ok(problems.materials.some((p) => /S009 isn't in Suppliers/.test(p)));
  assert.ok(problems.transactions.some((p) => /TRA0007\) buys M2 but its Amount is money in/.test(p)));
  assert.deepEqual(rowProblems(tables(), TENTACLES).transactions, []);
});

test('money and quantities are shown in pounds and without trailing zeros', () => {
  assert.equal(formatMoney(-34.32), '−£34.32');
  assert.equal(formatMoney(1234.5), '£1,234.50');
  assert.equal(formatMoney(1.716, true), '£1.716');
  assert.equal(formatQuantity(-3), '−3');
  assert.equal(formatQuantity(1.5), '1.5');
});
