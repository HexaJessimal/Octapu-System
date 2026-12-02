// Changing a tentacle's ID or name wherever the files write it, so nothing that points at it is
// lost. Pure text functions only; lib/retag.js finds the files and does the writing and renaming.
'use strict';

const { dependencyEntries, dependencyText, csvField } = require('./todos');
const { parseCatalog, catalogText } = require('./catalogs');

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Runs `change` on each line, keeping the file's own line endings.
function mapLines(text, change) {
  const parts = text.split(/(\r\n?|\n)/); // text, ending, text, ending…
  return parts.map((part, i) => (i % 2 ? part : change(part, i / 2))).join('');
}

// Links naming the tentacle by its ID: [[ID]], [[ID#Heading]], [[ID|Label]], a project's
// [[ID Title]], and the Review agenda's rules [[REVIEW|ID…]] and [[REVIEW_ALL|Tentacles#ID]].
// IDs are case-sensitive, as links are.
function retagLinks(text, from, to) {
  const pattern = new RegExp(`\\[\\[((?:REVIEW|REVIEW_ALL)\\|(?:Tentacles#)?)?${escapeRegex(from)}(?=[\\s#|\\]])`, 'g');
  return text.replace(pattern, (_, rule) => '[[' + (rule || '') + to);
}

// A project's name in a dependency starts with its tentacle's ID, as in "TIDE Deep Water LP".
const startsWithId = (name, id) => name.trim().split(/\s+/)[0] === id;
const swapId = (name, from, to) => to + name.trim().slice(from.length);

// Project Dependency values naming the tentacle's projects (or archive entries).
const DEPENDENCY_LINE = /^(\s*\*\*\s*Project Dependency\s*(?:\*\*\s*:|:\s*\*\*)\s*)(.*?)(\s*)$/i;
function retagDependencies(text, from, to) {
  return mapLines(text, (line) => {
    const m = line.match(DEPENDENCY_LINE);
    if (!m) return line;
    const entries = dependencyEntries(m[2]);
    if (!entries.some((e) => startsWithId(e.name, from))) return line;
    return m[1] + dependencyText(entries.map((e) => (startsWithId(e.name, from) ? Object.assign({}, e, { name: swapId(e.name, from, to) }) : e))) + m[3];
  });
}

// Headings that start with the ID: a project's `# ID Title` (`level` 1, the first only) or an
// _Archive.md or _Incubator.md entry's `## ID Title` (`level` 2, every one).
function retagHeadings(text, from, to, level) {
  const pattern = new RegExp(`^(#{${level}}\\s+)${escapeRegex(from)}(?=\\s)`);
  let done = false;
  return mapLines(text, (line) => {
    if (done || !pattern.test(line)) return line;
    if (level === 1) done = true;
    return line.replace(pattern, '$1' + to);
  });
}

// A tentacle's file title, `# Name`, when it's exactly the old name.
function renameTitle(text, from, to) {
  let done = false;
  return mapLines(text, (line) => {
    const m = !done && line.match(/^(#\s+)(.*?)(\s*)$/);
    if (!m) return line;
    done = true;
    return m[2] === from ? m[1] + to + m[3] : line;
  });
}

// The Plan's lines naming the tentacle, as `- Name` (its heading) or `- Name:` (its own file's
// tasks), which the Todos use to highlight what's in the latest focus.
function renamePlanEntries(text, from, to) {
  const pattern = new RegExp(`^(\\s*[-*]\\s+)${escapeRegex(from)}(:?)(\\s*)$`);
  return mapLines(text, (line) => line.replace(pattern, (_, start, colon, end) => start + to + colon + end));
}

// Values in the columns named `headings` (any case) that are `from`, ignoring case, become `to`.
// Returns the new text, or null if nothing changed.
// A CSV saved by Excel can start with a byte order mark, which is kept but not read as a heading.
const BOM = '﻿';
const withoutBom = (text) => (text.startsWith(BOM) ? [BOM, text.slice(1)] : ['', text]);

function retagCsvColumns(original, headings, from, to) {
  const [bom, text] = withoutBom(original);
  const { columns, rows } = parseCatalog(text);
  const wanted = headings.map((h) => h.toLowerCase());
  const at = columns.map((h, i) => (wanted.includes(h.trim().toLowerCase()) ? i : -1)).filter((i) => i !== -1);
  let changed = false;
  rows.forEach((row) =>
    at.forEach((i) => {
      if (row[i].trim().toLowerCase() === from.toLowerCase()) {
        row[i] = to;
        changed = true;
      }
    })
  );
  return changed ? bom + catalogText(text, columns, rows) : null;
}

// Tentacles.csv with the tentacle's row given its new ID and name, and the tentacles under it
// pointed at the new ID. Returns null if the tentacle isn't there.
function retagTentaclesCsv(original, id, { newId, newName }) {
  const [bom, text] = withoutBom(original);
  const { columns, rows } = parseCatalog(text);
  const col = (name) => columns.findIndex((h) => h.trim().toLowerCase() === name);
  const [idAt, nameAt, parentAt] = ['id', 'name', 'parent'].map(col);
  const row = rows.find((r) => r[idAt].trim() === id);
  if (idAt === -1 || !row) return null;
  row[idAt] = newId;
  if (nameAt !== -1) row[nameAt] = newName;
  if (parentAt !== -1) rows.forEach((r) => r[parentAt].trim() === id && (r[parentAt] = newId));
  return bom + catalogText(text, columns, rows);
}

// One project moving to another tentacle: `from` and `to` are its names, "OLD Title" and
// "NEW Title", with their IDs and its title. Links to it ([[OLD Title]], [[OLD Title#Heading]]),
// Project Dependencies on it, and the Review agenda's [[REVIEW|OLD#Title]] follow it. Its
// tentacle's other projects are left alone.
const nameKey = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();
function retagProject(text, from, to) {
  let out = text
    .replace(new RegExp(`\\[\\[${escapeRegex(from.name)}(?=[#|\\]])`, 'g'), '[[' + to.name)
    .replace(new RegExp(`\\[\\[(REVIEW\\|)${escapeRegex(from.id)}#${escapeRegex(from.title)}(?=\\]\\])`, 'g'), `[[$1${to.id}#${to.title}`);
  out = mapLines(out, (line) => {
    const m = line.match(DEPENDENCY_LINE);
    if (!m) return line;
    const entries = dependencyEntries(m[2]);
    const ours = (e) => nameKey(e.name) === nameKey(from.name);
    if (!entries.some(ours)) return line;
    return m[1] + dependencyText(entries.map((e) => (ours(e) ? Object.assign({}, e, { name: to.name }) : e))) + m[3];
  });
  return out;
}

// Tentacles.csv without the tentacle's row, or null if it isn't there.
function removeTentacleRow(original, id) {
  const [bom, text] = withoutBom(original);
  const { columns, rows } = parseCatalog(text);
  const idAt = columns.findIndex((h) => h.trim().toLowerCase() === 'id');
  const kept = rows.filter((r) => idAt === -1 || r[idAt].trim() !== id);
  return idAt === -1 || kept.length === rows.length ? null : bom + catalogText(text, columns, kept);
}

// A CSV file's text with one more row, in its own line endings.
function appendCsvRow(text, values) {
  const eol = (text.match(/\r\n?|\n/) || ['\r\n'])[0];
  return text.replace(/[\r\n]+$/, '') + eol + values.map((v) => csvField(String(v))).join(',') + eol;
}

// A project folder's name with the tentacle's new ID: "+TIDE_Deep_Water_LP" or an archived
// "2026-11-17_TIDE_Deep_Water_LP" becomes "+NEW_Deep_Water_LP". Null if it isn't the tentacle's.
function retagFolderName(name, prefix, from, to) {
  const rest = name.slice(prefix.length);
  return rest.startsWith(from + '_') ? prefix + to + rest.slice(from.length) : null;
}

module.exports = {
  retagLinks,
  retagDependencies,
  retagHeadings,
  renameTitle,
  renamePlanEntries,
  retagCsvColumns,
  retagTentaclesCsv,
  retagProject,
  removeTentacleRow,
  appendCsvRow,
  retagFolderName,
};
