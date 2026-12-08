// Reading and writing the data: settings files, project and tentacle folders, the Networking
// and catalog files, safe writes with change logs, and finding an editable document.
'use strict';

const fs = require('fs');
const path = require('path');
const {
  parseStatuses, withDefaultStatuses, parseTentacles, parseLeaders, parseOptions, parseHeader,
  withAdvance, tentacleChain, AGENDA_GROUPS, dependencyEntries, formatDate, STORAGE_FORMAT,
} = require('../todos');
const { ARCHIVE_FIELDS, parseNamedEntries, parseEventDate, readOldEventDate, milestoneTitles } = require('../document-edits');
const { isDateColumn, parseCatalogFileName, parseCatalog, nextCatalogNumber } = require('../catalogs');
const { RECORDS_FILE, STATUS_PREFIX, recordedStatuses, updateRecords } = require('../project-records');
const { RENAMED } = require('./renames');
const { diffLines, logName, appendToLog, isConflictCopy, conflictOriginal } = require('../changes');
const {
  DEVICE, requestContext, DASHBOARD_DIR, ROOT_DIR, dataPaths, readText, readDir, disk,
  currentRoot, at, isInside, readIfExists, forgetReads,
} = require('./context');
const { history, isKept, noteVersion } = require('./history');
const { isBehind } = require('./syncthing');

const AGENDA_HEADER = 'Type,Item,Checked';
const ARCHIVE_PREFIX = 'archive:'; // a Timeline row for an entry in _Archive.md
const ARCHIVE_FOLDER = 'archive'; // how edits name _Archive.md
const INCUBATOR_FOLDER = 'incubator'; // and _Incubator.md
// Edits name their document by folder. A tentacle's is this prefix plus its id.
const TENTACLE_PREFIX = 'tentacle:';
const NETWORKING_PREFIX = 'networking:';
const field = (label, match) => ({ label, match: match || new RegExp(`^${label.replace(/[/&]/g, '\\$&')}$`, 'i') });
// Which file each Networking page reads, how deep its entries' headings are, which of its
// `##` sections it lists (all of them if there's no `section`), and each entry's fields.
const NETWORKING = {
  contacts: {
    title: 'Contacts',
    tab: 'Contacts',
    noun: 'contact',
    file: 'Contacts.md',
    level: 3,
    // Contacts and leads are two ## sections of the same file, shown as two tabs of one page.
    section: /^(contacts|leads)$/i,
    fields: [
      field('Contact Details'),
      field('Links'),
      field('Events & Associations', /^events( & associations)?$/i),
      field('Notes', /^(.+ )?notes$/i), // also Label Notes, Studio Notes and so on
      field('Tasks'), // where a contact's tasks count, as on an event
    ],
  },
  events: {
    title: 'Events',
    tab: 'Events',
    noun: 'event',
    file: 'Events.md',
    level: 4,
    // Event Date also finds the plain **Date** written before it was renamed.
    fields: [
      field('Artist/s'),
      eventField('Application Deadline', 'date'),
      eventField('Event Date', 'range', /^(event )?date$/i),
      eventField('Booking Status', 'choice'),
      ...['Venue', 'Main Contact', 'Details', 'Payment', 'Tasks'].map((label) => field(label)),
    ],
    // The Yes/No fields Booking Status replaced. They're still read, so an event works until
    // Compatibility turns them into its Booking Status, but no longer shown or written.
    oldFields: [field('Application Submitted'), field('Booking Confirmed')],
  },
};

// The events fields written on one line and edited with their own controls, by `kind`: a
// single date, a date or range of dates, or one of BOOKING_STATUSES.
function eventField(label, kind, match) {
  return Object.assign(field(label, match), { kind });
}
// How far an event has got. A new event starts Proposed.
const BOOKING_STATUSES = ['Proposed', 'Applied', 'Booked', 'Declined'];
const bookingStatus = (value) => BOOKING_STATUSES.find((s) => s.toLowerCase() === String(value).trim().toLowerCase()) || null;
const isValidEventValue = (kind, value) => (kind === 'choice' ? !value.trim() || Boolean(bookingStatus(value)) : parseEventDate(value, kind === 'range') !== null);
// The value of an event's field, found by its label in the page's list of fields (or the
// old ones Booking Status replaced).
function eventValue(entry, label) {
  const spec = NETWORKING.events.fields.concat(NETWORKING.events.oldFields).find((f) => f.label === label);
  const found = entry.fields.find((f) => f.label !== null && spec.match.test(f.label));
  return found ? found.value.trim() : '';
}
const eventDateOf = (entry) => eventValue(entry, 'Event Date');
const hasOldBookingFields = (entry) => NETWORKING.events.oldFields.some((spec) => entry.fields.some((f) => f.label !== null && spec.match.test(f.label)));
// The Booking Status an event written with the old Yes/No fields has: booked is Booked;
// applied but not booked is Applied while the event's still to come, or Declined once it's
// over (`today`, YYYY-MM-DD); not applied is Proposed. An event with no date is still to come.
// A date typed by hand, which Compatibility converts in the same fix, is read too.
function oldBookingStatus(entry, today) {
  const yes = (label) => /^(y|yes|true|x|done)$/i.test(eventValue(entry, label));
  if (yes('Booking Confirmed')) return 'Booked';
  if (!yes('Application Submitted')) return 'Proposed';
  const date = parseEventDate(eventDateOf(entry)) || readOldEventDate(eventDateOf(entry)) || {};
  const last = date.end || date.start;
  return last && last < today ? 'Declined' : 'Applied';
}
// How far an event has got, in lower case: proposed, applied, booked or declined. One still
// written the old way is read as Compatibility would convert it.
function eventProgress(entry, today = formatDate(new Date(), STORAGE_FORMAT)) {
  const status = bookingStatus(eventValue(entry, 'Booking Status')) || (hasOldBookingFields(entry) ? oldBookingStatus(entry, today) : 'Proposed');
  return status.toLowerCase();
}
const isNetworkingField = (page) => (label) => page.fields.concat(page.oldFields || []).some((f) => f.match.test(label));
const DEFAULT_ROUNDUP_DAYS = 7; // only used if Options.csv doesn't set a usable ROUNDUP
const DEFAULT_COLOURS_FILE = path.resolve(DASHBOARD_DIR, 'defaults', 'Colours.csv');
const SETUP_DATE_FORMATS = ['DD.MM.YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'];
const setupFiles = () => ['STATUS_FILE', 'TENTACLES_FILE', 'LEADERS_FILE', 'OPTIONS_FILE', 'COLOURS_FILE'].map((name) => at()[name]);
const FALLBACK_DATE_FORMAT = 'YYYY-MM-DD'; // only used if Options.csv doesn't set DATEFORMAT
const FALLBACK_PROJECT_DIRS = 'Projects'; // only used if Options.csv has no PROJECTS row
// Folders the dashboard uses for something else, so they can't also hold projects.
const RESERVED_DIRS = new Set(
  [DASHBOARD_DIR, ...['NETWORKING_DIR', 'CATALOGS_DIR', 'INVENTORY_DIR', 'IMAGES_DIR', 'TIME_MANAGEMENT_DIR'].map((name) => dataPaths(ROOT_DIR)[name]), ...RENAMED.filter((rule) => rule.folder).flatMap((rule) => [rule.to, rule.from])].map((dir) => path.basename(dir).toLowerCase())
);
const ARCHIVED_FOLDER = /^\d{4}[.\-_]\d{2}[.\-_]\d{2}/;
// A project is archived once its folder starts with a date or it has a Date Closed. Either
// way it's hidden from the dashboard, even when SHOWARCHIVED is on.
const isArchived = (project) => ARCHIVED_FOLDER.test(project.name) || project.closed;

async function listMarkdown(dir) {
  const entries = await readDir(dir);
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md') && !isConflictCopy(e.name))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
}

// An error message if a name from Options.csv can't be a project directory. It has to be a
// single folder directly inside the main folder, and a name every operating system allows.
function projectDirError(name) {
  if (/[\\/:*?"<>|]/.test(name) || name.startsWith('.')) return `"${name}" needs to be the name of a single folder directly inside the Octapu-System folder.`;
  if (RESERVED_DIRS.has(name.toLowerCase())) return `"${name}" is already used by the dashboard, so it can't hold projects.`;
  if (AGENDA_GROUPS.some((g) => g.toLowerCase() === name.toLowerCase())) return `"${name}" is a review agenda group, so it can't be a project directory.`;
  return null;
}

// Every directory named by PROJECTS. A project is named by its folder, or by
// "directory/folder" outside the first directory, so that folders in different directories
// can't be mistaken for each other.
function parseProjectDirs(options) {
  const seen = new Set();
  const dirs = [];
  const value = options.PROJECTS === undefined ? FALLBACK_PROJECT_DIRS : options.PROJECTS;
  for (const name of splitList(value)) {
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    dirs.push({ name, fullPath: path.resolve(currentRoot(), name), error: projectDirError(name) });
  }
  const first = dirs.find((d) => !d.error);
  return dirs.map((d) => Object.assign(d, { prefix: d === first ? '' : `${d.name}/` }));
}

const readOptions = () => readLabelFile(at().OPTIONS_FILE, parseOptions, {});
const splitList = (value) => value.split(',').map((part) => part.trim()).filter(Boolean);

const readProjectDirs = async () => parseProjectDirs(await readOptions()).filter((d) => !d.error);

// The projects in one directory. A folder with no markdown in it holds something else, such
// as images, so it isn't a project. A project with no usable Project Type shows as Milestone.
// Its `status` is the one recorded in the directory's _Projects.csv, or else `folderStatus`,
// what its folder's prefix says (null without one). isArchived comes before either.
async function listDirectory(directory) {
  let entries;
  try {
    entries = await readDir(directory.fullPath);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
    throw err;
  }
  const folders = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
  const listed = await Promise.all(
    folders.map(async (e) => ({
      folder: directory.prefix + e.name,
      name: e.name,
      directory: directory.name,
      fullPath: path.join(directory.fullPath, e.name),
      files: await listMarkdown(path.join(directory.fullPath, e.name)),
    }))
  );
  const projects = listed.filter((p) => p.files.length);
  const recorded = recordedStatuses(await readIfExists(recordsPath(directory.fullPath)), projects.map((p) => p.name));
  for (const project of projects) {
    project.folderStatus = { '+': 'active', '-': 'inactive' }[project.name[0]] || null;
    project.status = recorded.get(project.name) || project.folderStatus || 'unknown';
    project.files = mainFirst(project.files, pickPrimary(project.name, project.files));
    const { projectType, dates } = parseHeader(await readProjectFile(project, primaryFile(project)), []);
    project.ongoing = Boolean(projectType) && projectType.known === 'Ongoing';
    project.closed = Boolean(dates.closed.value);
  }
  return projects;
}

// Every project, or only those of one Project Type ('milestone' or 'ongoing').
async function listProjects(type) {
  const all = (await Promise.all((await readProjectDirs()).map(listDirectory))).flat();
  return type ? all.filter((p) => p.ongoing === (type === 'ongoing')) : all;
}

const isActive = (project) => project.status === 'active';
const recordsPath = (dir) => path.join(dir, RECORDS_FILE);

// A directory's _Projects.csv and its text with every project there in it, or `updated` null
// when it's up to date. A new row's Status is the folder's, or INACTIVE without a + or -, and an
// archived project's is always INACTIVE. `set` changes one, as { folder name: 'ACTIVE' }.
async function recordChanges(directory, set = {}) {
  const tentacles = await readTentacles();
  const projects = [];
  for (const project of await listDirectory(directory)) {
    const rest = project.name.replace(STATUS_PREFIX, '');
    const status = isArchived(project) ? 'INACTIVE' : set[project.name];
    projects.push({
      Directory: project.name,
      Tentacle: rest.includes('_') ? await projectTentacleId(project, tentacles) : '',
      Name: projectTitle(project.name) || rest,
      Status: status || (project.folderStatus === 'active' ? 'ACTIVE' : 'INACTIVE'),
      force: Boolean(status),
    });
  }
  // In a fixed order, so computers that add the same projects write the same text.
  projects.sort((a, b) => (a.Directory < b.Directory ? -1 : 1));
  const full = recordsPath(directory.fullPath);
  const text = await readIfExists(full);
  return { full, text, updated: projects.length ? updateRecords(text, projects) : null };
}

// Brings the directory's records up to date. Only inside enqueueWrite, as every edit is.
async function saveProjectRecords(directory, set) {
  const { full, text, updated } = await recordChanges(directory, set);
  if (updated === null) return;
  if (text === null) await disk.writeFile(full, updated, { encoding: 'utf8', flag: 'wx' });
  else await writeFileSafely(full, updated);
}

// The same after another change, or while a page loads, neither of which a record that can't
// be saved should stop.
const noteProjectRecords = (directory, set) => saveProjectRecords(directory, set).catch((err) => console.error(`Could not update ${directory.name}/${RECORDS_FILE}:`, err.message));

// Viewing a projects list or a project adds any project the directory's records lack. Not while
// another computer's version is waiting or still arriving, as that would add to the conflict.
async function syncProjectRecords(directory) {
  if (isBehind() || (await readDir(directory.fullPath)).some((e) => conflictOriginal(e.name) === RECORDS_FILE)) return;
  if ((await recordChanges(directory)).updated === null) return;
  await enqueueWrite(() => requestContext.run(Object.assign({}, requestContext.getStore(), { cache: new Map() }), () => noteProjectRecords(directory)));
  forgetReads();
}

const directoryOf = async (project) => (await readProjectDirs()).find((d) => d.name === project.directory);

const primaryFile = (project) => pickPrimary(project.name, project.files);
const readProjectFile = (project, file) => readText(path.join(project.fullPath, file));

// A tentacle's or Ongoing project's blocks marked **Task List**: Yes, in file order, sent
// separately from the Scratchpad's other blocks.
function splitTaskLists(blocks) {
  return {
    blocks: blocks.filter((b) => !b.taskList),
    taskLists: blocks.filter((b) => b.taskList).map((b) => Object.assign({}, b, { name: b.title })),
  };
}

// A project's title: its folder without the status prefix or tentacle.
function projectTitle(folder) {
  return folder.replace(STATUS_PREFIX, '').split('_').slice(1).join(' ').trim();
}

// A project's name in the markdown: its folder without the status prefix, so it stays
// valid when the project moves between active, inactive and archived.
function projectName(folder) {
  return folder.replace(STATUS_PREFIX, '').replace(/_/g, ' ');
}

// The entries in _Archive.md, one per project archived in HEADERS mode.
async function readArchive() {
  const text = await readIfExists(at().ARCHIVE_FILE);
  return text === null ? [] : parseNamedEntries(text, ARCHIVE_FIELDS);
}

// The archive entries a project can depend on: those in _Archive.md, in HEADERS mode only.
const dependableArchive = async () => ((await readArchiveMode()) === 'FULL' ? [] : readArchive());

const dependencyKey = (text) => text.trim().replace(/\s+/g, ' ').toLowerCase();

// What a Project Dependency value names: a project's folder, or else an entry in
// `archive` as "archive:Title", or null. An entry's title, "TENTACLEID Title", is written the
// same way as a project's name, so the file doesn't need to say which it is.
function resolveDependency(value, projects, archive = []) {
  const key = dependencyKey(value);
  if (!key) return null;
  const match = projects.find((p) => dependencyKey(projectName(p.name)) === key);
  if (match) return match.folder;
  const entry = archive.find((e) => dependencyKey(e.title) === key);
  return entry ? ARCHIVE_PREFIX + entry.title : null;
}

// Every entry of a Project Dependency value, { name, milestones, target }, with `target` as
// resolveDependency gives it (null for a name that matches nothing).
const resolveDependencies = (value, projects, archive = []) =>
  dependencyEntries(value).map(({ name, milestones }) => ({ name, milestones, target: resolveDependency(name, projects, archive) }));

// Each project's dependencies, as a Map of folder -> the folders it depends on, and each
// project's milestone titles, for the dependency picker.
async function dependencyGraph(projects) {
  const parents = new Map();
  const milestones = new Map();
  for (const project of projects) {
    const content = await readProjectFile(project, primaryFile(project));
    const targets = resolveDependencies(parseHeader(content, []).dependency.value, projects).map((d) => d.target).filter(Boolean);
    if (targets.length) parents.set(project.folder, targets);
    milestones.set(project.folder, milestoneTitles(content));
  }
  return { parents, milestones };
}

// The projects `folder` may depend on, each with its milestone titles: not archived, not
// itself, and not any project that already depends on it by any route, which would make a
// loop. Then the entries in `archive`, apart from `folder` itself when it's one of them.
async function dependencyChoices(folder, projects, archive = []) {
  const { parents, milestones } = await dependencyGraph(projects);
  const dependsOnFolder = (candidate) => {
    const seen = new Set();
    const walk = (at) => {
      if (at === folder) return true;
      if (seen.has(at)) return false;
      seen.add(at);
      return (parents.get(at) || []).some(walk);
    };
    return walk(candidate);
  };
  const live = projects.filter((p) => !isArchived(p) && !dependsOnFolder(p.folder));
  const taken = new Set(live.map((p) => dependencyKey(projectName(p.name))));
  const archived = archive.map((e) => e.title).filter((title) => ARCHIVE_PREFIX + title !== folder && !taken.has(dependencyKey(title)));
  return live
    .map((p) => ({ id: projectName(p.name), name: projectName(p.name), milestones: milestones.get(p.folder) || [] }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .concat(archived.sort((a, b) => a.localeCompare(b)).map((title) => ({ id: title, name: `${title} (archived)`, milestones: [] })));
}

// A submitted list of dependencies, [{ name, milestones }], checked against `choices` (from
// dependencyChoices): each must be a choice, once. Milestones the project hasn't got are
// dropped, and all of them, or none, means the whole project. Returns { error } or { list }.
function cleanDependencies(list, choices) {
  const key = (name) => String(name).trim().replace(/\s+/g, ' ').toLowerCase();
  const seen = new Set();
  const cleaned = [];
  for (const { name, milestones } of list) {
    const choice = choices.find((c) => c.id === name);
    if (!choice) return { error: `"${name}" can't be chosen as a dependency.` };
    if (seen.has(choice.id)) return { error: `"${name}" is listed twice.` };
    seen.add(choice.id);
    const chosen = choice.milestones.filter((title) => (milestones || []).some((m) => key(m) === key(title)));
    cleaned.push({ name: choice.id, milestones: chosen.length && chosen.length < choice.milestones.length ? chosen : null });
  }
  return { list: cleaned };
}

// A project's main file is named after the title in its folder name. Case, spaces and
// underscores don't matter, so "First_album.md" counts for "+MUSART_First_album".
const sameFileName = (a, b) => a.replace(/[\s_]+/g, ' ').trim().toLowerCase() === b.replace(/[\s_]+/g, ' ').trim().toLowerCase();
const namedFile = (folder, files) => files.find((f) => sameFileName(fileTitle(f), projectTitle(folder))) || null;

// The named file, or else the first alphabetically, which Compatibility then points out.
const pickPrimary = (folder, files) => namedFile(folder, files) || files[0];

// A folder's files with the main one first, as its file tabs show them.
const mainFirst = (files, main) => (main ? [main, ...files.filter((f) => f !== main)] : files);

// Label files are re-read on every use, so edits apply without a restart.
async function readLabelFile(file, parse, fallback) {
  try {
    return parse(await readText(file));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

const readStatuses = async () => withAdvance(withDefaultStatuses(await readLabelFile(at().STATUS_FILE, parseStatuses, [])));
const readTentacles = () => readLabelFile(at().TENTACLES_FILE, parseTentacles, []);

// Archived tentacles' folders are kept in _Tentacles/_Archive, with a record of each one's row
// (lib/retag.js archiveTentacle). Their IDs stay valid in the Inventory, whose old rows name them.
const TENTACLE_ARCHIVE_DIR = '_Archive';
const TENTACLE_ARCHIVE_RECORD = 'Archived Tentacles.csv';
async function readArchivedTentacleIds() {
  const text = await readIfExists(path.join(at().TENTACLE_DIR, TENTACLE_ARCHIVE_DIR, TENTACLE_ARCHIVE_RECORD));
  return text === null ? [] : parseCatalog(text).rows.map((row) => (row[0] || '').trim()).filter(Boolean);
}
const readLeaders = () => readLabelFile(at().LEADERS_FILE, parseLeaders, []);

// On/off options and their values when Options.csv doesn't have them. The Options page always
// lists them, and saving one adds it to the file.
// The last five show or hide whole parts of the dashboard. They change nothing in the files.
const SWITCH_OPTIONS = {
  SHOWARCHIVED: 'FALSE',
  SYNCCONFLICTS: 'FALSE',
  MULTIUSER: 'FALSE',
  CONTACTS: 'TRUE',
  EVENTS: 'TRUE',
  CATALOGS: 'TRUE',
  FINANCEINVENTORY: 'TRUE',
  TIMEMANAGEMENT: 'TRUE',
};
const SWITCH_VALUES = ['TRUE', 'FALSE'];

// Options with a fixed set of values, shown as a dropdown, and the value used when the file
// doesn't have them. ARCHIVEMODE: HEADERS keeps an archived project's header in _Archive.md
// and leaves its folder alone, for Syncthing to move off; FULL renames the folder instead.
const CHOICE_OPTIONS = {
  ARCHIVEMODE: { values: ['HEADERS', 'FULL'], fallback: 'HEADERS' },
  // CUSTOM is _Options/Colours.csv. The others are the theme files in _Dashboard/defaults/themes.
  THEME: { values: ['DARK', 'LITE', 'MONO', 'CYAN', 'NEON', 'CUSTOM'], fallback: 'DARK' },
  CORNERS: { values: ['ROUND', 'SQUARE'], fallback: 'ROUND' },
};

// The file's options in its order, then any switch or choice it doesn't have yet, where
// saving adds it.
// Options no longer used. They aren't shown on the Options page, and Compatibility's Core
// files page offers to take them out of Options.csv.
const RETIRED_OPTIONS = ['TASKLISTS'];

async function readOptionsWithSwitches() {
  const options = Object.fromEntries(Object.entries(await readOptions()).filter(([key]) => !RETIRED_OPTIONS.includes(key)));
  const defaults = Object.assign({}, SWITCH_OPTIONS, ...Object.entries(CHOICE_OPTIONS).map(([key, c]) => ({ [key]: c.fallback })));
  return Object.assign({}, options, ...Object.entries(defaults).filter(([key]) => !(key in options)).map(([key, value]) => ({ [key]: value })));
}

// A choice option's value, or its fallback if the file's value isn't one of its choices.
async function readChoice(key) {
  const value = ((await readOptions())[key] || '').toUpperCase();
  return CHOICE_OPTIONS[key].values.includes(value) ? value : CHOICE_OPTIONS[key].fallback;
}
const readArchiveMode = () => readChoice('ARCHIVEMODE');

// SHOWARCHIVED: archived rows stay visible on project, tentacle, Contacts and Events pages.
// A switch missing from Options.csv takes its default from SWITCH_OPTIONS.
const readSwitch = async (key) => ((await readOptions())[key] || SWITCH_OPTIONS[key] || '').toUpperCase() === 'TRUE';
const readShowArchived = () => readSwitch('SHOWARCHIVED');

// Which parts of the dashboard this entity shows (the CONTACTS ... TIMEMANAGEMENT switches).
// They only hide things: nothing in any file changes when one is off.
async function readFeatures() {
  const [contacts, events, catalogs, financeInventory, timeManagement] = await Promise.all(
    ['CONTACTS', 'EVENTS', 'CATALOGS', 'FINANCEINVENTORY', 'TIMEMANAGEMENT'].map(readSwitch)
  );
  return { contacts, events, catalogs, financeInventory, timeManagement };
}

async function readRoundupDays() {
  const options = await readOptions();
  return /^[1-9]\d*$/.test(options.ROUNDUP || '') ? Number(options.ROUNDUP) : DEFAULT_ROUNDUP_DAYS;
}

async function readDateFormat() {
  const options = await readOptions();
  return options.DATEFORMAT || FALLBACK_DATE_FORMAT;
}

// A YYYY-MM-DD date as a whole number of days, so two can be subtracted.
const dayNumber = (date) => {
  const [year, month, day] = date.split('-').map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / 86400000);
};

// `date` moved by a number of days, as YYYY-MM-DD.
const shiftDate = (date, days) => new Date((dayNumber(date) + days) * 86400000).toISOString().slice(0, 10);

// Every tentacle, each followed by those under it, with its top-level tentacle's ID as `root`
// and its `level` (0 for a top-level tentacle). Tentacles in a loop are left out.
function tentacleTree(tentacles) {
  const placed = tentacles.map((o) => ({ o, chain: tentacleChain(tentacles, o.id) })).filter((t) => t.chain);
  const below = (parent) =>
    placed
      .filter((t) => (t.o.parent || null) === parent)
      .flatMap((t) => [{ id: t.o.id, name: t.o.name, parent: t.o.parent || null, root: t.chain[0], level: t.chain.length - 1 }, ...below(t.o.id)]);
  return below(null);
}

// A tentacle's markdown lives in its own folder, nested under its parents' folders.
function tentaclePlace(tentacles, id) {
  const tentacle = tentacles.find((o) => o.id === id);
  const chain = tentacle && tentacleChain(tentacles, id);
  if (!chain) return null;
  const dir = path.resolve(at().TENTACLE_DIR, ...chain);
  return isInside(at().TENTACLE_DIR, dir) ? { tentacle, chain, dir } : null;
}

// A tentacle's main file: the one named after it, or else the first in its folder.
const primaryTentacleFile = (tentacle, files) => (files.includes(`${tentacle.name}.md`) ? `${tentacle.name}.md` : files[0]);

async function tentacleFiles(dir) {
  try {
    return await listMarkdown(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

// Writes one at a time, so two quick changes can't overwrite each other.
let writeQueue = Promise.resolve();
function enqueueWrite(task) {
  const run = writeQueue.then(task);
  writeQueue = run.catch(() => {});
  return run;
}

// On Windows a rename over a file fails for a moment while something else has it open, such
// as Syncthing scanning it or Obsidian saving, so it's tried again a few times before giving up.
const RENAME_WAITS = [50, 100, 200, 400, 800];
async function renameOver(from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await disk.rename(from, to);
    } catch (err) {
      if (attempt >= RENAME_WAITS.length || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      await new Promise((resolve) => setTimeout(resolve, RENAME_WAITS[attempt]));
    }
  }
}

// Writes to a temp file then renames, so a crash can't leave a half-written markdown file.
// What it replaces and what it writes both go into this computer's history, and a markdown
// file's change is added to its change log while MULTIUSER is on.
async function writeFileSafely(full, data) {
  const { mode } = await fs.promises.stat(full);
  const before = isKept(path.basename(full)) ? await fs.promises.readFile(full) : null;
  if (before !== null) await noteVersion(full, before, 'outside'); // unless it's already the newest
  const temp = `${full}.${process.pid}.tmp`;
  try {
    await disk.writeFile(temp, data, { encoding: 'utf8', mode });
    await renameOver(temp, full);
  } catch (err) {
    await disk.rm(temp, { force: true });
    throw err;
  }
  if (before === null) return;
  await noteVersion(full, Buffer.from(data), 'dashboard', currentUser());
  await recordChange(full, String(before), String(data));
}

const currentUser = () => (requestContext.getStore() || {}).user;

// Settles a Syncthing conflict copy: 'keep' deletes it, 'use' puts it in place of the original
// first. Both sides go into the history before anything changes, or else nothing does.
async function settleCopy(original, copy, action) {
  const read = (full) => fs.promises.readFile(full).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  const [other, current] = [await read(copy), await read(original)];
  if (other === null) return { code: 404, body: { error: 'That conflict copy was not found.' } };
  try {
    await history.add(original, other, 'conflict');
    if (current !== null) await history.add(original, current, 'outside');
  } catch (err) {
    return { code: 500, body: { error: `Nothing was changed, as the two versions couldn't be kept in the history (${err.message}).` } };
  }
  if (action === 'use' && current === null) await disk.writeFile(original, other, { flag: 'wx' });
  else if (action === 'use') await writeFileSafely(original, other);
  await disk.rm(copy, { force: true });
  return { code: 200, body: { ok: true } };
}

const isMarkdown = (full) => full.toLowerCase().endsWith('.md');

// Keeps a new markdown file's first version, and logs it as every one of its lines added.
async function recordCreated(full, content) {
  await noteVersion(full, Buffer.from(content), 'dashboard', currentUser());
  await recordChange(full, '', content);
}

// Adds an entry to this machine's log for the file, naming the logged-in user, and drops
// entries older than twice ROUNDUP. A failed log write is reported but never undoes the edit.
async function recordChange(full, before, after) {
  if (!isMarkdown(full) || before === after || !(await readSwitch('MULTIUSER'))) return;
  const hunks = diffLines(before, after);
  if (!hunks.length) return; // only line endings changed
  const log = path.join(path.dirname(full), logName(path.basename(full), DEVICE));
  try {
    const existing = await readIfExists(log);
    const text = appendToLog(existing, { time: new Date(), user: currentUser() || 'Unknown', device: DEVICE, hunks }, await changelogCutoff());
    const temp = `${log}.${process.pid}.tmp`;
    await disk.writeFile(temp, text, 'utf8');
    await renameOver(temp, log);
  } catch (err) {
    console.error(`Could not update the change log ${log}:`, err.message);
  }
}

// Change logs keep twice the ROUNDUP period, so a Review can always see the whole period.
async function changelogCutoff() {
  return new Date(Date.now() - 2 * (await readRoundupDays()) * 24 * 60 * 60 * 1000);
}

// The path of a project's or tentacle's markdown file, or null if there's no such file.
// Folder and file must match real entries exactly, which blocks any path tricks.
async function editableFile(folder, file) {
  // _Archive.md, edited from the Archive Index.
  if (folder === ARCHIVE_FOLDER) return file === path.basename(at().ARCHIVE_FILE) && (await readIfExists(at().ARCHIVE_FILE)) !== null ? at().ARCHIVE_FILE : null;
  // _Incubator.md, edited from the Incubator.
  if (folder === INCUBATOR_FOLDER) return file === path.basename(at().INCUBATOR_FILE) && (await readIfExists(at().INCUBATOR_FILE)) !== null ? at().INCUBATOR_FILE : null;
  if (folder.startsWith(NETWORKING_PREFIX)) {
    const page = networkingPage(folder.slice(NETWORKING_PREFIX.length));
    const full = page && page.file === file ? path.join(at().NETWORKING_DIR, file) : null;
    return full && (await readIfExists(full)) !== null ? full : null;
  }
  if (folder.startsWith(TENTACLE_PREFIX)) {
    const place = tentaclePlace(await readTentacles(), folder.slice(TENTACLE_PREFIX.length));
    return place && (await tentacleFiles(place.dir)).includes(file) ? path.join(place.dir, file) : null;
  }
  const project = (await listProjects()).find((p) => p.folder === folder);
  return project && project.files.includes(file) ? path.join(project.fullPath, file) : null;
}

// Runs `transform` over a project or tentacle file and saves the result. A null result
// means the line it targeted has changed.
async function updateProjectFile(folder, file, transform) {
  const full = await editableFile(folder, file);
  if (!full) return { code: 404, body: { error: 'File not found.' } };

  const content = await fs.promises.readFile(full, 'utf8');
  const updated = transform(content);
  if (updated === null) return { code: 409, body: { error: 'That line has changed in the file, so nothing was updated.' } };
  if (updated !== content) await writeFileSafely(full, updated);
  return { code: 200, body: { ok: true } };
}

// A project's current tentacle's ID: from its page title, or else its folder name.
async function projectTentacleId(project, tentacles) {
  const { title } = parseHeader(await readProjectFile(project, primaryFile(project)), tentacles);
  return (title && title.tentacle) || project.name.replace(STATUS_PREFIX, '').split('_')[0];
}

const nameOfTentacle = (tentacles, id) => {
  const tentacle = tentacles.find((o) => o.id === id);
  return tentacle ? tentacle.name : id;
};

// A project's current tentacle's friendly name.
const projectTentacleName = async (project, tentacles) => nameOfTentacle(tentacles, await projectTentacleId(project, tentacles));

// The name of the top-level tentacle a tentacle sits under, or is, for the Todos filter. Null
// when the tentacle isn't in Tentacles.csv, such as a folder not named TENTACLE_Title.
function topTentacleName(tentacles, id) {
  const place = tentaclePlace(tentacles, id);
  return place ? nameOfTentacle(tentacles, place.chain[0]) : null;
}

const networkingPage = (name) => (Object.hasOwn(NETWORKING, name) ? NETWORKING[name] : null);

const isFolder = (full) => fs.promises.stat(full).then((s) => s.isDirectory(), () => false);

const folderTentacle = (name) => name.replace(STATUS_PREFIX, '').split('_')[0];

const fileTitle = (file) => file.replace(/\.md$/i, '');

// Returns an error message, or null if `text` works as a single line of text.
function lineError(text) {
  if (!text) return 'Enter some text.';
  return /[\r\n]/.test(text) ? 'Keep this to a single line.' : null;
}

// Shared by the three "add something with a name" requests.
function addNamed(body, name, insert) {
  const text = name.trim();
  const error = lineError(text);
  if (error) return { code: 400, body: { error } };
  return updateProjectFile(body.folder, body.file, (content) => insert(content, text));
}

// Applies one row's edit to a label file, creating the file if this is its first row.
async function editLabelFile(file, header, edit, body) {
  const existing = await readIfExists(file);
  const result = edit(existing && existing.trim() ? existing : `${header}\r\n`, body);
  if (result.error) return { code: 400, body: { error: result.error } };
  if (existing === null) {
    await disk.mkdir(path.dirname(file), { recursive: true });
    await disk.writeFile(file, result.text, 'utf8');
  } else {
    await writeFileSafely(file, result.text);
  }
  return { code: 200, body: { ok: true } };
}

// ---------- catalogs ----------

// Every TAG_Name.csv in the _Catalogs folder, by name. Other files there are left alone.
async function listCatalogs() {
  let names;
  try {
    names = (await readDir(at().CATALOGS_DIR)).map((entry) => entry.name);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names.filter((name) => !isConflictCopy(name)).map(parseCatalogFileName).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
}

const readCatalogFile = (catalog) => readText(path.join(at().CATALOGS_DIR, catalog.file));

async function collectCatalogs() {
  const catalogs = await listCatalogs();
  return { catalogs: await Promise.all(catalogs.map(async (c) => Object.assign({ count: parseCatalog(await readCatalogFile(c)).rows.length }, c))) };
}

// A catalog by its exact file name among those listed, so no other file can be reached.
const findCatalog = async (file) => (await listCatalogs()).find((c) => c.file === file) || null;

async function readCatalog(file) {
  const catalog = await findCatalog(file);
  if (!catalog) return null;
  const { columns, rows } = parseCatalog(await readCatalogFile(catalog));
  const [dateFormat, images, tentacles] = await Promise.all([readDateFormat(), listImages(), readTentacles()]);
  return Object.assign(
    {
      columns,
      rows,
      dateColumns: columns.filter(isDateColumn),
      next: nextCatalogNumber(catalog.tag, rows),
      dateFormat,
      // For the Image column's picker and the Owner (or Tentacle) column's dropdown.
      images,
      tentacles: tentacleTree(tentacles).map(({ id, name, level }) => ({ id, name, level })),
    },
    catalog
  );
}

// Every picture in the entity's _Images, as a tree of folders, for the catalog's image picker.
// Paths use forward slashes, as [[IMAGE#...]] links do. Folders with no pictures are left out.
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg)$/i;
async function listImages(dir = at().IMAGES_DIR, prefix = '') {
  let entries;
  try {
    entries = await readDir(dir);
  } catch {
    return { folders: [], images: [] };
  }
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  const shown = entries.filter((e) => !e.name.startsWith('.')).sort(byName);
  const folders = await Promise.all(
    shown.filter((e) => e.isDirectory()).map(async (e) => Object.assign({ name: e.name, path: prefix + e.name }, await listImages(path.join(dir, e.name), prefix + e.name + '/')))
  );
  return {
    folders: folders.filter((f) => f.folders.length || f.images.length),
    images: shown.filter((e) => e.isFile() && IMAGE_FILE.test(e.name)).map((e) => ({ name: e.name, path: prefix + e.name })),
  };
}

module.exports = {
  AGENDA_HEADER,
  ARCHIVE_PREFIX,
  ARCHIVE_FOLDER,
  INCUBATOR_FOLDER,
  TENTACLE_PREFIX,
  NETWORKING_PREFIX,
  field,
  NETWORKING,
  BOOKING_STATUSES,
  bookingStatus,
  oldBookingStatus,
  hasOldBookingFields,
  isValidEventValue,
  eventValue,
  eventDateOf,
  eventProgress,
  isNetworkingField,
  DEFAULT_ROUNDUP_DAYS,
  DEFAULT_COLOURS_FILE,
  SETUP_DATE_FORMATS,
  setupFiles,
  FALLBACK_PROJECT_DIRS,
  isArchived,
  STATUS_PREFIX,
  listMarkdown,
  projectDirError,
  parseProjectDirs,
  readOptions,
  splitList,
  RETIRED_OPTIONS,
  readProjectDirs,
  listDirectory,
  listProjects,
  isActive,
  recordsPath,
  saveProjectRecords,
  noteProjectRecords,
  syncProjectRecords,
  directoryOf,
  primaryFile,
  readProjectFile,
  splitTaskLists,
  projectTitle,
  projectName,
  readArchive,
  dependableArchive,
  dependencyKey,
  resolveDependency,
  resolveDependencies,
  dependencyChoices,
  cleanDependencies,
  namedFile,
  mainFirst,
  readStatuses,
  readTentacles,
  readArchivedTentacleIds,
  TENTACLE_ARCHIVE_DIR,
  TENTACLE_ARCHIVE_RECORD,
  readLeaders,
  SWITCH_OPTIONS,
  SWITCH_VALUES,
  CHOICE_OPTIONS,
  readOptionsWithSwitches,
  readChoice,
  readArchiveMode,
  readSwitch,
  readShowArchived,
  readFeatures,
  readRoundupDays,
  readDateFormat,
  dayNumber,
  shiftDate,
  tentaclePlace,
  tentacleTree,
  primaryTentacleFile,
  tentacleFiles,
  enqueueWrite,
  writeFileSafely,
  currentUser,
  settleCopy,
  recordCreated,
  changelogCutoff,
  editableFile,
  updateProjectFile,
  projectTentacleId,
  projectTentacleName,
  topTentacleName,
  networkingPage,
  isFolder,
  folderTentacle,
  fileTitle,
  lineError,
  addNamed,
  editLabelFile,
  listCatalogs,
  readCatalogFile,
  collectCatalogs,
  findCatalog,
  readCatalog,
};
