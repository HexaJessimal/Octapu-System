// _Projects.csv: the list of projects kept in each project directory, which holds whether each
// is active. Pure text functions only; lib/store.js does the file work.
'use strict';

const { parseCsv } = require('./todos');
const { catalogText } = require('./catalogs');

const RECORDS_FILE = '_Projects.csv';
const RECORD_COLUMNS = ['Tentacle', 'Name', 'Status', 'Directory'];

// What a folder's name says, whatever comes before it: "+INK_Tour", "-INK_Tour" and
// "2026-11-30_INK_Tour" are the same project, so a folder renamed by hand keeps its record.
const STATUS_PREFIX = /^(\+|-|\d{4}[.\-_]\d{2}[.\-_]\d{2}_?)/;
const keyOf = (directory) => directory.trim().replace(STATUS_PREFIX, '').toLowerCase();

// The file's headings and rows, with any of the four columns it lacks added at the end.
function parseRecords(text) {
  const all = parseCsv(text || '').filter((row) => row.some((v) => v.trim() !== ''));
  const columns = all.length ? all[0].map((h) => h.trim()) : RECORD_COLUMNS.slice();
  RECORD_COLUMNS.forEach((name) => {
    if (!columns.some((h) => h.toLowerCase() === name.toLowerCase())) columns.push(name);
  });
  const at = Object.fromEntries(RECORD_COLUMNS.map((name) => [name, columns.findIndex((h) => h.toLowerCase() === name.toLowerCase())]));
  return { columns, at, rows: all.slice(1).map((row) => columns.map((_, i) => row[i] || '')) };
}

// Each folder's row, as a Map: the row naming it exactly, or else one not taken that names it
// with another status prefix.
function matchRows({ rows, at }, folders) {
  const found = new Map();
  const taken = new Set();
  const claim = (test) =>
    folders.forEach((folder) => {
      const row = found.has(folder) ? null : rows.find((r) => !taken.has(r) && test(r[at.Directory], folder));
      if (!row) return;
      found.set(folder, row);
      taken.add(row);
    });
  claim((directory, folder) => directory.trim() === folder);
  claim((directory, folder) => keyOf(directory) === keyOf(folder));
  return found;
}

// Each folder's recorded status, 'active' or 'inactive'. One with no row, or with anything
// else typed as its Status, is left out.
function recordedStatuses(text, folders) {
  const table = parseRecords(text);
  const statuses = new Map();
  matchRows(table, folders).forEach((row, folder) => {
    const status = row[table.at.Status].trim().toLowerCase();
    if (['active', 'inactive'].includes(status)) statuses.set(folder, status);
  });
  return statuses;
}

const withoutBom = (text) => (text.startsWith('\uFEFF') ? ['\uFEFF', text.slice(1)] : ['', text]);
const write = (text, { columns, rows }) => {
  const [bom, body] = withoutBom(text || '');
  return bom + catalogText(body, columns, rows);
};

// The file's text with a row for every project given, or null if nothing has changed. Each is
// { Directory, Tentacle, Name, Status, force }. Status only fills a new row, unless `force`;
// the rest is kept up to date. Rows for folders that aren't here are kept, as a project's
// folder may only be on another computer.
function updateRecords(text, projects) {
  const table = parseRecords(text);
  const found = matchRows(table, projects.map((p) => p.Directory));
  let changed = false;
  projects.forEach((project) => {
    let row = found.get(project.Directory);
    const isNew = !row;
    if (isNew) table.rows.push((row = table.columns.map(() => '')));
    RECORD_COLUMNS.forEach((name) => {
      if (name === 'Status' && !isNew && !project.force) return;
      if (row[table.at[name]] === project[name]) return;
      row[table.at[name]] = project[name];
      changed = true;
    });
  });
  return changed ? write(text, table) : null;
}

// The text with one project's folder renamed and its tentacle changed, or null if it has no
// row. Its name before the rename finds the row, as nothing else about the two may match.
function renameRecord(text, from, to, tentacle) {
  const table = parseRecords(text);
  const row = matchRows(table, [from]).get(from);
  if (!row) return null;
  row[table.at.Directory] = to;
  row[table.at.Tentacle] = tentacle;
  return write(text, table);
}

module.exports = { RECORDS_FILE, STATUS_PREFIX, recordedStatuses, updateRecords, renameRecord };
