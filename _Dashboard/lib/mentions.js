// Everywhere someone has been #tagged, for the bottom of the Todos sidebar.
'use strict';

const path = require('path');
const { createMatcher, scanLines, findMentions, mentionPattern } = require('../todos');
const { parseCatalog } = require('../catalogs');
const { TABLES, parseTable, records } = require('../inventory');
const { at, readText, readIfExists } = require('./context');
const {
  TENTACLE_PREFIX, NETWORKING_PREFIX, INCUBATOR_FOLDER, isArchived, listProjects, readProjectFile,
  readStatuses, readTentacles, tentaclePlace, tentacleFiles, networkingPage, readFeatures,
  readLeaders, listCatalogs, readCatalogFile,
} = require('./store');
const { tablePath } = require('./inventory');
const { taskScope, networkingScope, networkingFiles } = require('./tasks');
const { waitingIdeas } = require('./documents');

// The mentions of the leader called `name`, as { tag, items }, or null if there's no such
// leader. Each item is placed like a todo (folder, file and line), or has a `label` and `href`.
async function collectMentions(name) {
  const leader = (await readLeaders()).find((l) => l.name === name);
  if (!leader) return null;
  const tag = leader.id;
  const statuses = await readStatuses();
  const items = [];

  // A task is shown without its status. Archived ones are left out, as pages don't show them.
  function addFrom(content, scope, placeOf) {
    const found = findMentions(content, tag);
    if (!found.length) return;
    const tasks = new Map(scanLines(content, createMatcher(statuses, scope)).map((t) => [t.line, t]));
    found.forEach(({ line, text }) => {
      const task = tasks.get(line);
      const place = placeOf(line);
      if (!place || (task && task.type === 'ARCHIVED')) return;
      items.push(Object.assign({ line, text: task ? task.text : text, ticked: Boolean(task) && (task.mark === 'x' || task.cancelled) }, place));
    });
  }

  const scope = await taskScope();
  for (const project of await listProjects()) {
    if (isArchived(project)) continue;
    for (const file of project.files) addFrom(await readProjectFile(project, file), scope, () => ({ folder: project.folder, file }));
  }
  const tentacles = await readTentacles();
  for (const row of tentacles) {
    const place = tentaclePlace(tentacles, row.id);
    if (!place) continue;
    const tentacle = { root: place.chain[0], id: row.id, name: row.name };
    for (const file of await tentacleFiles(place.dir)) {
      addFrom(await readText(path.join(place.dir, file)), scope, () => ({ folder: TENTACLE_PREFIX + row.id, file, tentacle }));
    }
  }
  for (const page of await networkingFiles()) {
    const key = page.folder.slice(NETWORKING_PREFIX.length);
    addFrom(page.content, networkingScope(networkingPage(key)), (line) => {
      const entry = page.entryAt(line);
      if (entry) return { file: page.file, networking: { page: key, name: page.name, title: entry.title } };
      return { file: page.file, label: page.name, href: `networking.html?page=${key}&view=raw&line=${line}` };
    });
  }
  // Ideas still waiting. A line belongs to the last ## heading at or above it.
  const incubator = await readIfExists(at().INCUBATOR_FILE);
  if (incubator !== null) {
    const ideas = waitingIdeas(incubator);
    const headings = incubator.split(/\r\n?|\n/).flatMap((text, i) => (/^##\s/.test(text) ? [i + 1] : []));
    addFrom(incubator, scope, (line) => {
      const heading = headings.filter((h) => h <= line).pop();
      const idea = ideas.find((e) => e.line === heading);
      return idea ? { folder: INCUBATOR_FOLDER, file: path.basename(at().INCUBATOR_FILE), label: idea.title, href: 'incubator.html#' + encodeURIComponent(idea.title) } : null;
    });
  }

  const features = await readFeatures();
  const pattern = mentionPattern(tag);
  const addCells = (cells, label, href) => cells.filter((v) => pattern.test(v)).forEach((text) => items.push({ text, label, href }));
  if (features.catalogs) {
    for (const catalog of await listCatalogs()) {
      for (const row of parseCatalog(await readCatalogFile(catalog)).rows) {
        addCells(row, `${catalog.name} ${row[0]}`, `catalog.html?file=${encodeURIComponent(catalog.file)}&id=${encodeURIComponent(row[0].trim())}`);
      }
    }
  }
  if (features.financeInventory) {
    for (const [name, table] of Object.entries(TABLES)) {
      const idName = table.columns.find((c) => c.kind === 'id').name;
      for (const record of records(parseTable(await readIfExists(tablePath(name)), name), name)) {
        const cells = Object.values(record).filter((v) => typeof v === 'string');
        addCells(cells, `${table.title} ${record[idName]}`, `inventory.html?table=${name}&id=${encodeURIComponent(record[idName])}`);
      }
    }
  }
  return { tag, items };
}

module.exports = { collectMentions };
