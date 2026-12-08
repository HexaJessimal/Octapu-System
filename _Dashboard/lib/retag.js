// Renaming a tentacle or changing its ID, and every reference to it, so no task or link that
// points at it is lost: Tentacles.csv (and the tentacles under it), its folder and main file,
// the folders and titles of projects named with its ID, links, Project Dependencies, archive and
// incubator entries, the Review agenda, catalogs, the Inventory and the Plan. Also archiving a
// tentacle, and moving a project to another tentacle. The text rules are in ../retag.js.
'use strict';

const fs = require('fs');
const path = require('path');
const { at, disk } = require('./context');
const {
  readTentacles, tentaclePlace, listProjects, readProjectDirs, writeFileSafely, folderTentacle, primaryFile, projectTitle,
  recordsPath, STATUS_PREFIX, TENTACLE_ARCHIVE_DIR, TENTACLE_ARCHIVE_RECORD,
} = require('./store');
const { tablePath } = require('./inventory');
const { tentacleError, archiveProject } = require('./documents');
const { renameWithLogs, fixCompatibility } = require('./compatibility');
const { isConflictCopy } = require('../changes');
const { cleanName, formatDate, STORAGE_FORMAT } = require('../todos');
const retag = require('../retag');
const { renameRecord } = require('../project-records');

// Every markdown file under `dir`, at any depth, leaving out Syncthing's conflict copies and
// hidden folders (such as Obsidian's).
async function markdownUnder(dir) {
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const found = [];
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) found.push(...(await markdownUnder(full)));
    else if (e.isFile() && /\.md$/i.test(e.name) && !isConflictCopy(e.name)) found.push(full);
  }
  return found;
}

// Every markdown file of the entity that can name a tentacle or project: its project
// directories, tentacles, Networking and Time Management, and its archive, incubator and Task
// Archive.
async function entityMarkdown() {
  const p = at();
  const dirs = [...(await readProjectDirs()).map((d) => d.fullPath), p.TENTACLE_DIR, p.NETWORKING_DIR, p.TIME_MANAGEMENT_DIR];
  return new Set((await Promise.all(dirs.map(markdownUnder))).flat().concat([p.ARCHIVE_FILE, p.INCUBATOR_FILE, p.TASK_ARCHIVE_FILE]));
}

const readOrNull = (full) => fs.promises.readFile(full, 'utf8').catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
// A rename onto a name that differs only in case is the same file on Windows and macOS.
const taken = (from, to) => from.toLowerCase() !== to.toLowerCase() && fs.existsSync(to);
const conflict = (error) => ({ code: 409, body: { error: error + ', so nothing was changed.' } });

// A set of changes worked out before anything is written: each file's new text, then files
// and folders to rename, then a last file (Tentacles.csv), so a failure on the way leaves that
// naming what's on disk. apply() does them in order, and undoes them in reverse if any step
// fails, returning an error message, or null when it's all done.
function changeSet() {
  const edits = new Map();
  const renames = [];
  let last = null;
  return {
    async edit(full, change) {
      const current = edits.has(full) ? edits.get(full).after : await readOrNull(full);
      if (current === null) return;
      const after = change(current);
      if (after === null || after === current) return;
      edits.set(full, { before: edits.has(full) ? edits.get(full).before : current, after });
    },
    renameFile: (dir, from, to) => renames.push({ kind: 'file', dir, from, to }),
    renameFolder: (from, to) => renames.push({ kind: 'folder', from, to }),
    lastly: (full, text) => (last = { full, text }),
    async apply() {
      const undo = [];
      try {
        for (const [full, { before, after }] of edits) {
          await writeFileSafely(full, after);
          undo.push(() => writeFileSafely(full, before));
        }
        for (const r of renames) {
          if (r.kind === 'file') {
            await renameWithLogs(r.dir, r.from, r.to);
            undo.push(() => renameWithLogs(r.dir, r.to, r.from));
          } else {
            await disk.rename(r.from, r.to);
            undo.push(() => disk.rename(r.to, r.from));
          }
        }
        if (last) await writeFileSafely(last.full, last.text);
      } catch (err) {
        for (const step of undo.reverse()) await step().catch((e) => console.error('Could not undo a step:', e.message));
        return `Could not finish (${err.code || err.message}), so everything was put back. A file or folder may be open in another program.`;
      }
      return null;
    },
  };
}

// ---------- renaming a tentacle ----------

// `id` is the tentacle's ID now; `name` and `newId` what they become (either may be unchanged).
async function renameTentacle(body) {
  const id = body.id.trim();
  const newName = cleanName(body.name);
  const newId = body.newId.trim();
  const tentacles = await readTentacles();
  const place = tentaclePlace(tentacles, id);
  if (!place) return { code: 404, body: { error: 'That tentacle is no longer in Tentacles.csv.' } };
  const { tentacle, dir } = place;
  const error = tentacleError(newName, newId);
  if (error) return { code: 400, body: { error } };
  const idChanged = newId !== id;
  const nameChanged = newName !== tentacle.name;
  if (!idChanged && !nameChanged) return { code: 400, body: { error: 'Nothing has changed.' } };
  if (idChanged && tentacles.some((t) => t !== tentacle && t.id.toLowerCase() === newId.toLowerCase())) {
    return { code: 409, body: { error: `A tentacle with the ID "${newId}" already exists.` } };
  }

  const p = at();
  const changes = changeSet();
  const ours = idChanged ? (await listProjects()).filter((project) => folderTentacle(project.name) === id) : [];

  if (idChanged) {
    const titles = new Set(ours.map((project) => path.join(project.fullPath, primaryFile(project))));
    for (const full of await entityMarkdown()) {
      await changes.edit(full, (text) => {
        let out = retag.retagDependencies(retag.retagLinks(text, id, newId), id, newId);
        if (full === p.ARCHIVE_FILE || full === p.INCUBATOR_FILE) out = retag.retagHeadings(out, id, newId, 2);
        if (titles.has(full)) out = retag.retagHeadings(out, id, newId, 1);
        return out;
      });
    }
    await changes.edit(p.AGENDA_FILE, (text) => retag.retagLinks(text, id, newId));
    for (const table of ['products', 'transactions']) await changes.edit(tablePath(table), (text) => retag.retagCsvColumns(text, ['Tentacle'], id, newId));
  }
  // Catalogs name a tentacle by its ID, or by its name in older files.
  const catalogs = (await fs.promises.readdir(p.CATALOGS_DIR).catch(() => [])).filter((f) => /\.csv$/i.test(f));
  for (const file of catalogs) {
    const full = path.join(p.CATALOGS_DIR, file);
    if (idChanged) await changes.edit(full, (text) => retag.retagCsvColumns(text, ['Owner', 'Tentacle'], id, newId));
    if (nameChanged) await changes.edit(full, (text) => retag.retagCsvColumns(text, ['Owner', 'Tentacle'], tentacle.name, newName));
  }

  if (nameChanged) {
    // The main file is named and titled after the tentacle.
    const main = path.join(dir, `${tentacle.name}.md`);
    if (fs.existsSync(main)) {
      await changes.edit(main, (text) => retag.renameTitle(text, tentacle.name, newName));
      if (taken(main, path.join(dir, `${newName}.md`))) return conflict(`${path.basename(dir)} already has a file called "${newName}.md"`);
      changes.renameFile(dir, `${tentacle.name}.md`, `${newName}.md`);
    }
    await changes.edit(p.FOCUS_FILE, (text) => retag.renamePlanEntries(text, tentacle.name, newName));
  }

  if (idChanged) {
    // The tentacle's own folder, after anything inside it has been written and renamed.
    const target = path.join(path.dirname(dir), newId);
    if (fs.existsSync(dir)) {
      if (taken(dir, target)) return conflict(`A folder called "${newId}" is already there`);
      changes.renameFolder(dir, target);
    }
    for (const project of ours) {
      const prefix = (project.name.match(STATUS_PREFIX) || [''])[0];
      const renamed = retag.retagFolderName(project.name, prefix, id, newId);
      const to = path.join(path.dirname(project.fullPath), renamed);
      if (taken(project.fullPath, to)) return conflict(`A project folder called "${renamed}" is already there`);
      // Its record is found by its folder's name, so it follows the rename to keep its status.
      await changes.edit(recordsPath(path.dirname(project.fullPath)), (text) => renameRecord(text, project.name, renamed, newId));
      changes.renameFolder(project.fullPath, to);
    }
  }
  const csv = await readOrNull(p.TENTACLES_FILE);
  const newCsv = csv === null ? null : retag.retagTentaclesCsv(csv, id, { newId, newName });
  if (newCsv === null) return { code: 404, body: { error: 'That tentacle is no longer in Tentacles.csv.' } };
  changes.lastly(p.TENTACLES_FILE, newCsv);

  const failed = await changes.apply();
  if (failed) return { code: 500, body: { error: failed } };
  const root = place.chain[0] === id ? newId : place.chain[0];
  return { code: 200, body: { ok: true, id: newId, root } };
}

// ---------- archiving a tentacle ----------

// Archived tentacles' folders, and a record of each one's row, so it can be put back by hand.
const ARCHIVE_DIR = TENTACLE_ARCHIVE_DIR;
const ARCHIVE_RECORD = TENTACLE_ARCHIVE_RECORD;
const RECORD_HEADER = 'id,Name,Parent,Date Archived';

// Takes the tentacle out of Tentacles.csv and moves its folder into _Tentacles/_Archive, so the
// dashboard no longer shows it. Its projects stay where they are: Compatibility lists them, to
// move to another tentacle or archive. One with tentacles under it is refused, as they'd be
// left without a parent.
async function archiveTentacle({ id }) {
  const tentacles = await readTentacles();
  const place = tentaclePlace(tentacles, id);
  if (!place) return { code: 404, body: { error: 'That tentacle is no longer in Tentacles.csv.' } };
  const { tentacle, dir } = place;
  const under = tentacles.filter((t) => t.parent === id);
  if (under.length) return { code: 409, body: { error: `${tentacle.name} has ${under.map((t) => t.name).join(', ')} under it. Archive ${under.length === 1 ? 'it' : 'them'} first.` } };

  const p = at();
  const csv = await readOrNull(p.TENTACLES_FILE);
  const newCsv = csv === null ? null : retag.removeTentacleRow(csv, id);
  if (newCsv === null) return { code: 404, body: { error: 'That tentacle is no longer in Tentacles.csv.' } };
  const today = formatDate(new Date(), STORAGE_FORMAT);
  const archiveDir = path.join(p.TENTACLE_DIR, ARCHIVE_DIR);
  // A tentacle with this ID archived before keeps its folder; this one gets the date.
  const target = [id, `${id} ${today}`].map((name) => path.join(archiveDir, name)).find((full) => !fs.existsSync(full));
  if (!target) return conflict(`_Tentacles/${ARCHIVE_DIR} already has a folder for ${id} from today`);

  await disk.mkdir(archiveDir, { recursive: true });
  const changes = changeSet();
  if (fs.existsSync(dir)) changes.renameFolder(dir, target);
  changes.lastly(p.TENTACLES_FILE, newCsv);
  const failed = await changes.apply();
  if (failed) return { code: 500, body: { error: failed } };
  // The record is only a note for putting it back, so a failure here doesn't undo the rest.
  const recordFile = path.join(archiveDir, ARCHIVE_RECORD);
  const record = (await readOrNull(recordFile)) || RECORD_HEADER + '\r\n';
  await disk.writeFile(recordFile, retag.appendCsvRow(record, [id, tentacle.name, tentacle.parent || '', today]), 'utf8').catch((err) => console.error('Could not note the archived tentacle:', err.message));
  const projects = (await listProjects()).filter((project) => folderTentacle(project.name) === id).length;
  return { code: 200, body: { ok: true, projects } };
}

// ---------- moving a project to another tentacle ----------

// Moves a project to tentacle `to`: its folder ("+OLD_Title" becomes "+NEW_Title"), the
// tentacle in its title, and every link, dependency and agenda rule naming it.
async function moveProject(folder, to) {
  const tentacles = await readTentacles();
  if (!tentacles.some((t) => t.id === to)) return { code: 400, body: { error: `"${to}" is not in Tentacles.csv.` } };
  const project = (await listProjects()).find((p) => p.folder === folder);
  if (!project) return { code: 404, body: { error: 'That project is no longer there.' } };
  const from = folderTentacle(project.name);
  const prefix = (project.name.match(STATUS_PREFIX) || [''])[0];
  const renamed = retag.retagFolderName(project.name, prefix, from, to);
  if (!renamed) return { code: 400, body: { error: "Its folder doesn't start with a tentacle ID." } };
  const target = path.join(path.dirname(project.fullPath), renamed);
  if (taken(project.fullPath, target)) return conflict(`A project folder called "${renamed}" is already there`);

  const title = projectTitle(project.name);
  const names = { from: { name: `${from} ${title}`, id: from, title }, to: { name: `${to} ${title}`, id: to, title } };
  const main = path.join(project.fullPath, primaryFile(project));
  const changes = changeSet();
  for (const full of await entityMarkdown()) {
    await changes.edit(full, (text) => {
      const out = retag.retagProject(text, names.from, names.to);
      return full === main ? retag.retagHeadings(out, from, to, 1) : out;
    });
  }
  await changes.edit(at().AGENDA_FILE, (text) => retag.retagProject(text, names.from, names.to));
  await changes.edit(recordsPath(path.dirname(project.fullPath)), (text) => renameRecord(text, project.name, renamed, to));
  changes.renameFolder(project.fullPath, target);
  const failed = await changes.apply();
  return failed ? { code: 500, body: { error: failed } } : { code: 200, body: { ok: true } };
}

// The value of Compatibility's tentacle choice that archives the project instead.
const ARCHIVE_CHOICE = '*archive';

// Compatibility's Fix issues, with one more choice for a project whose tentacle isn't in
// Tentacles.csv: another tentacle to move it to, or to archive it. That's done on its own, as
// it renames the folder the rest of the fix would look for; the box can be fixed again after.
async function fixOrMoveProject(body) {
  if (body.type !== 'projects' || !body.tentacle) return fixCompatibility(body);
  if (body.tentacle === ARCHIVE_CHOICE) return archiveProject({ folder: body.key });
  return moveProject(body.key, body.tentacle);
}

module.exports = { renameTentacle, archiveTentacle, fixOrMoveProject };
