// Keeping shared data safe: a regular look through every entity's files, which keeps a version
// of anything changed outside the dashboard and finds Syncthing's conflict copies, and the Sync
// page's answers.
'use strict';

const fs = require('fs');
const path = require('path');
const { conflictOriginal, conflictOf, diffLines } = require('../changes');
const { requestContext, ROOT_DIR, at, currentRoot, readEntities, entityRootOf, disk } = require('./context');
const { history, isKept, hashOf, noteVersion } = require('./history');
const { checkState, syncthingInfo } = require('./syncthing');
const { readProjectDirs, enqueueWrite, writeFileSafely, currentUser, settleCopy, editableFile, readDateFormat } = require('./store');

const SCAN_EVERY = 10 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const MAX_BYTES = 4 * 1024 * 1024; // a bigger file isn't one the dashboard works with

const entriesOf = (dir) => fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);

// The markdown and CSV files straight inside `dir`, or at any depth, conflict copies included.
async function filesIn(dir, deep = false) {
  const found = [];
  for (const e of await entriesOf(dir)) {
    const full = path.join(dir, e.name);
    if (e.isFile() && /\.(md|csv)$/i.test(e.name)) found.push(full);
    else if (deep && e.isDirectory() && !e.name.startsWith('.')) found.push(...(await filesIn(full, true)));
  }
  return found;
}

// The files the dashboard works with, in every entity. A project folder's own folders are left
// alone, as they can hold anything.
async function dataFiles() {
  const found = new Set(await filesIn(ROOT_DIR));
  for (const entity of await readEntities()) {
    await requestContext.run({ root: entityRootOf(entity), entity }, async () => {
      const p = at();
      const lists = [filesIn(currentRoot()), filesIn(p.TENTACLE_DIR, true), ...[p.OPTIONS_DIR, p.NETWORKING_DIR, p.TIME_MANAGEMENT_DIR, p.CATALOGS_DIR, p.INVENTORY_DIR].map((dir) => filesIn(dir))];
      for (const directory of await readProjectDirs()) {
        lists.push(filesIn(directory.fullPath));
        for (const e of await entriesOf(directory.fullPath)) if (e.isDirectory() && !e.name.startsWith('.')) lists.push(filesIn(path.join(directory.fullPath, e.name)));
      }
      (await Promise.all(lists)).flat().forEach((full) => found.add(full));
    });
  }
  return [...found];
}

const seen = new Map(); // each file's size and time when last looked at
let copies = []; // the conflict copies found by the last look

async function scanFiles() {
  const files = await dataFiles();
  copies = files.filter((full) => conflictOriginal(path.basename(full)));
  for (const full of files) {
    if (!isKept(path.basename(full))) continue;
    const stat = await fs.promises.stat(full).catch(() => null);
    const mark = stat && `${stat.mtimeMs}|${stat.size}`;
    if (!stat || stat.size > MAX_BYTES || seen.get(full) === mark) continue;
    // In turn with edits, so a save in progress isn't taken for another app's change.
    await enqueueWrite(async () => {
      const data = await fs.promises.readFile(full).catch(() => null);
      if (data === null) return;
      await noteVersion(full, data, 'outside');
      seen.set(full, mark);
    });
  }
}

// Looks through the files every few seconds for as long as the server runs.
function startSync() {
  let pruned = 0;
  const look = async () => {
    try {
      await Promise.all([scanFiles(), checkState()]);
      if (Date.now() - pruned > DAY) {
        pruned = Date.now();
        await enqueueWrite(() => history.prune());
      }
    } catch (err) {
      console.error('Could not look through the data files:', err.message);
    }
    setTimeout(look, SCAN_EVERY).unref();
  };
  look();
}

// ---------- the Sync page ----------

// For the menu, from the last look.
const syncSummary = () => ({ conflicts: copies.length, syncthing: syncthingInfo() });

// The same, checked now, for the warning before a change that touches many files.
async function syncState() {
  await Promise.all([scanFiles(), checkState()]);
  return syncSummary();
}

const readOrNull = (full) => fs.promises.readFile(full).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));

async function readSync() {
  const summary = await syncState();
  const conflicts = [];
  for (const full of copies) {
    const name = path.basename(full);
    const original = path.join(path.dirname(full), conflictOriginal(name));
    const [current, other] = await Promise.all([readOrNull(original), readOrNull(full)]);
    if (other === null) continue;
    conflicts.push(Object.assign(conflictOf(path.basename(original), name), { path: history.relOf(full), original: history.relOf(original), missing: current === null, hunks: diffLines(String(current || ''), String(other)) }));
  }
  return Object.assign(summary, { conflicts, dateFormat: await readDateFormat() });
}

// Settles a conflict copy by its path, which has to be one just found.
async function settleSyncConflict({ path: rel, action }) {
  const full = (await dataFiles()).find((f) => history.relOf(f) === rel && conflictOriginal(path.basename(f)));
  if (!full) return { code: 404, body: { error: 'That conflict copy was not found.' } };
  const result = await settleCopy(path.join(path.dirname(full), conflictOriginal(path.basename(full))), full, action);
  copies = copies.filter((f) => f !== full);
  return result;
}

// ---------- earlier versions ----------

// A file with a history, by its path in the data folder, or by the document showing it.
async function findKept({ path: rel, folder, file }) {
  if (folder) {
    const full = await editableFile(folder, file || '');
    return full && { rel: history.relOf(full), full };
  }
  return (await history.versionsOf(rel || '')).length ? { rel, full: path.join(ROOT_DIR, rel) } : null;
}

// Without a file, every file with a history. With one, its versions, newest first. With a
// `hash` too, how that version differs from the file now.
async function readFileHistory(query) {
  if (!query.path && !query.folder) {
    const files = await history.files();
    return { files: files.map((f) => Object.assign(f, { missing: !fs.existsSync(path.join(ROOT_DIR, f.path)) })) };
  }
  const kept = await findKept(query);
  if (!kept) return null;
  const current = await readOrNull(kept.full);
  if (query.hash) {
    const data = await history.read(kept.rel, query.hash);
    return data && { hunks: diffLines(String(current || ''), String(data)) };
  }
  return { path: kept.rel, current: current && hashOf(current), versions: (await history.versionsOf(kept.rel)).reverse() };
}

// Puts an earlier version back, as long as the file is still as the page showed it (`current`
// is its hash, or null if it wasn't there). The version replaced is kept too.
async function restoreVersion({ path: rel, hash, current }) {
  const kept = await findKept({ path: rel });
  const data = kept && (await history.read(rel, hash));
  if (!data) return { code: 404, body: { error: 'That version is no longer kept.' } };
  const now = await readOrNull(kept.full);
  if ((now && hashOf(now)) !== current) return { code: 409, body: { error: 'The file has changed since this list was drawn, so nothing was restored.' } };
  if (now === null) {
    await disk.mkdir(path.dirname(kept.full), { recursive: true });
    await disk.writeFile(kept.full, data, { flag: 'wx' });
    await noteVersion(kept.full, data, 'dashboard', currentUser());
  } else await writeFileSafely(kept.full, data);
  return { code: 200, body: { ok: true } };
}

module.exports = { startSync, syncSummary, syncState, readSync, settleSyncConflict, readFileHistory, restoreVersion };
