// Earlier versions of the data's markdown and CSV files, kept on this computer only (beside the
// app's settings, never in the data folder), so nothing lost to a sync conflict or a mistake is
// gone for good. Each version's bytes are stored once, by their hash, and each file has a list
// of its versions, oldest first.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { configPath } = require('../appconfig');
const { isConflictCopy } = require('../changes');
const { ROOT_DIR, isInside } = require('./context');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const KEEP_DAYS = 90;
const DAY = 24 * 60 * 60 * 1000;

const hashOf = (data) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 40);
const isHash = (text) => /^[0-9a-f]{40}$/.test(text);
const isKept = (name) => /\.(md|csv)$/i.test(name) && !isConflictCopy(name);

// The history of the files under `root`, kept in `dir`.
function createHistory(dir, root) {
  const blobs = path.join(dir, 'versions');
  const lists = path.join(dir, 'files');
  const latest = new Map(); // each file's newest version's hash, once known
  // A file is named by its path in the data folder, with forward slashes.
  const relOf = (full) => path.relative(root, full).split(path.sep).join('/');
  const listFile = (rel) => path.join(lists, hashOf(rel) + '.jsonl');
  const blobFile = (hash) => path.join(blobs, hash + '.gz');

  // A list file's versions. The first line names the file, and a line cut short by a crash is skipped.
  async function readList(full) {
    let text;
    try {
      text = await fs.promises.readFile(full, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
    const lines = text.split('\n').flatMap((line) => {
      try {
        return line ? [JSON.parse(line)] : [];
      } catch {
        return [];
      }
    });
    const named = lines.find((l) => typeof l.path === 'string');
    return named ? { path: named.path, versions: lines.filter((l) => l.hash) } : null;
  }

  const versionsOf = async (rel) => ((await readList(listFile(rel))) || { versions: [] }).versions;

  // Adds a version, unless it's the same as the newest. `by` says where it came from:
  // dashboard, outside (another app, or Syncthing) or conflict (a conflict copy).
  async function add(full, data, by, user) {
    if (!isInside(root, full) || !isKept(path.basename(full))) return;
    const rel = relOf(full);
    const hash = hashOf(data);
    if (!latest.has(rel)) latest.set(rel, ((await versionsOf(rel)).pop() || {}).hash);
    if (latest.get(rel) === hash) return;
    await fs.promises.mkdir(blobs, { recursive: true, mode: 0o700 });
    await fs.promises.mkdir(lists, { recursive: true, mode: 0o700 });
    // An older version that's back is touched, so pruning knows it's in use again.
    const now = new Date();
    await fs.promises.utimes(blobFile(hash), now, now).catch(async () => {
      const temp = `${blobFile(hash)}.${process.pid}.tmp`;
      await fs.promises.writeFile(temp, await gzip(data));
      await fs.promises.rename(temp, blobFile(hash));
    });
    const entry = JSON.stringify(Object.assign({ time: now.toISOString(), hash, size: data.length, by }, user ? { user } : {})) + '\n';
    await fs.promises.writeFile(listFile(rel), JSON.stringify({ path: rel }) + '\n' + entry, { flag: 'wx' }).catch((err) => {
      if (err.code !== 'EEXIST') throw err;
      return fs.promises.appendFile(listFile(rel), entry);
    });
    latest.set(rel, hash);
  }

  // One version's bytes, or null if that file never had it or it's been pruned.
  async function read(rel, hash) {
    if (!isHash(hash) || !(await versionsOf(rel)).some((v) => v.hash === hash)) return null;
    return fs.promises.readFile(blobFile(hash)).then(gunzip, () => null);
  }

  // Every file with a history, the most recently changed first.
  async function files() {
    const names = await fs.promises.readdir(lists).catch(() => []);
    const found = [];
    for (const name of names) {
      const list = name.endsWith('.jsonl') ? await readList(path.join(lists, name)) : null;
      if (list && list.versions.length) found.push({ path: list.path, versions: list.versions.length, changed: list.versions[list.versions.length - 1].time });
    }
    return found.sort((a, b) => b.changed.localeCompare(a.changed));
  }

  // Drops versions older than KEEP_DAYS, always keeping each file's newest, then the stored
  // bytes nothing lists. Those from the last day stay, as their line may be about to be written.
  async function prune(now = Date.now()) {
    const used = new Set();
    for (const name of await fs.promises.readdir(lists).catch(() => [])) {
      const full = path.join(lists, name);
      const list = name.endsWith('.jsonl') ? await readList(full) : null;
      if (!list) continue;
      const kept = list.versions.filter((v, i) => i === list.versions.length - 1 || now - Date.parse(v.time) < KEEP_DAYS * DAY);
      kept.forEach((v) => used.add(v.hash));
      if (kept.length < list.versions.length) await fs.promises.writeFile(full, [{ path: list.path }, ...kept].map((l) => JSON.stringify(l) + '\n').join(''));
    }
    for (const name of await fs.promises.readdir(blobs).catch(() => [])) {
      if (used.has(name.replace(/\.gz$/, ''))) continue;
      const full = path.join(blobs, name);
      const { mtimeMs } = await fs.promises.stat(full);
      if (now - mtimeMs > DAY) await fs.promises.rm(full, { force: true });
    }
  }

  return { relOf, add, versionsOf, read, files, prune };
}

const history = createHistory(path.join(path.dirname(configPath()), 'history', hashOf(path.resolve(ROOT_DIR)).slice(0, 16)), ROOT_DIR);

// Adds a version without ever stopping the save it belongs to.
const noteVersion = (full, data, by, user) => history.add(full, data, by, user).catch((err) => console.error(`Could not keep a version of ${full}:`, err.message));

module.exports = { KEEP_DAYS, createHistory, hashOf, isKept, history, noteVersion };
