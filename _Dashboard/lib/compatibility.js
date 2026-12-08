// The Compatibility pages: what doesn't match the expected layout, and the fixes for it.
'use strict';

const fs = require('fs');
const path = require('path');
const {
  parseHeader, createMatcher, taskBlockLines, findTodos, STORAGE_FORMAT, formatDate, projectTitleError,
  parseTimeframes, LEADER_FIELD, OLD_LEADER_FIELD, parseColours,
  renameColourRows, removeOptionRow,
} = require('../todos');
const {
  tentacleProblems, projectProblems, unknownMarkdown, hasDashboardStructure, applyFixes,
  milestoneTitles, ARCHIVE_FIELDS, parseNamedEntries, renameOldLeader, parseEntries, eventDateValue,
  readOldEventDate, setInlineField, removeEntryField, markTaskLists,
} = require('../document-edits');
const { RENAMED, RENAMED_COLOURS, renamed, renameDir: renameDirIn } = require('./renames');
const { logName, isLogOf } = require('../changes');
const { readText, disk, currentRoot, at, readIfExists } = require('./context');
const {
  TENTACLE_PREFIX, NETWORKING_PREFIX, NETWORKING, isValidEventValue, isNetworkingField, isArchived, bookingStatus, oldBookingStatus,
  STATUS_PREFIX, listMarkdown, parseProjectDirs, readOptions, listProjects,
  primaryFile, readProjectFile, projectTitle, namedFile, readStatuses, readTentacles, readLeaders,
  tentaclePlace, primaryTentacleFile, tentacleFiles, writeFileSafely, updateProjectFile, isFolder,
  folderTentacle, fileTitle, editLabelFile, DEFAULT_COLOURS_FILE, splitList, tentacleTree, readArchivedTentacleIds,
} = require('./store');
const { entryTaskLines } = require('./tasks');
const { NOT_FOUND, eventFieldTarget } = require('./networking');
const { writeTentacleFile } = require('./documents');
const { TABLES: INVENTORY_TABLES, TABLE_NAMES: INVENTORY_NAMES, headingProblems, fixHeadings, rowProblems } = require('../inventory');
const { readTables, tablePath } = require('./inventory');

// What Fix issues would write for each of an event's own-control fields that needs it, as
// { at, value } (at: its place in the page's fields), and the old fields it would remove, as
// { remove } (their match), with the problems found. A value that can't be converted is left
// alone and shown as an error.
function eventFixes(entry, today = formatDate(new Date(), STORAGE_FORMAT)) {
  const fields = NETWORKING.events.fields;
  const problems = [];
  const fixes = [];
  const fixable = (text, at, value) => {
    problems.push({ text, kind: 'fixable' });
    fixes.push({ at, value });
  };
  const oldFields = NETWORKING.events.oldFields.map((spec) => entry.fields.find((f) => f.label !== null && spec.match.test(f.label))).filter(Boolean);
  fields.forEach((spec, at) => {
    if (!spec.kind) return;
    const found = entry.fields.find((f) => f.label !== null && spec.match.test(f.label));
    // An event written before Booking Status has Application Submitted and Booking Confirmed
    // instead: they become its Booking Status, and are removed.
    if (!found && spec.kind === 'choice' && oldFields.length) {
      const status = oldBookingStatus(entry, today);
      const was = oldFields.map((f) => `${f.label} "${f.value.trim() || 'blank'}"`).join(' and ');
      const why = status === 'Declined' ? ', as the event is over' : status === 'Applied' ? ', as the event is still to come' : '';
      return fixable(`${was} will become Booking Status: ${status}${why}`, at, status);
    }
    if (!found) return fixable(`Missing ${spec.label}`, at, spec.kind === 'choice' ? 'Proposed' : '');
    const value = found.value.trim();
    const renamed = found.label !== spec.label;
    if (spec.kind === 'choice' && value && bookingStatus(value) && bookingStatus(value) !== value) {
      return fixable(`${spec.label} "${value}" will become ${bookingStatus(value)}`, at, bookingStatus(value));
    }
    if (isValidEventValue(spec.kind, value)) {
      // Rewritten on one line under its new name, keeping the value.
      if (renamed || (value && !found.inline)) fixable(renamed ? `"${found.label}" should be called ${spec.label}` : `${spec.label} should be on the same line as its label`, at, value);
      return;
    }
    if (spec.kind === 'choice') {
      return problems.push({ text: `${spec.label} "${value}" isn't Proposed, Applied, Booked or Declined. Choose one on the Events page.`, kind: 'error' });
    }
    const old = readOldEventDate(value);
    if (old && (spec.kind === 'range' || old.start === old.end)) {
      const converted = eventDateValue(old);
      return fixable(`${spec.label} "${value}" will become ${converted || 'blank'}`, at, converted);
    }
    problems.push({ text: `${spec.label} "${value.replace(/\s*\n\s*/g, ' ')}" isn't a date the dashboard can read. Change it on the Events page.`, kind: 'error' });
  });
  // The old fields go once they're in Booking Status (or it already has one), as they're no
  // longer read.
  const converting = fixes.some((f) => fields[f.at].kind === 'choice') && oldFields.length;
  NETWORKING.events.oldFields.forEach((spec) => {
    const found = oldFields.find((f) => spec.match.test(f.label));
    if (!found) return;
    if (!converting) problems.push({ text: `${found.label} is no longer used, as Booking Status has replaced it`, kind: 'fixable' });
    fixes.push({ remove: (label) => spec.match.test(label) });
  });
  return { problems, fixes };
}

// Every event whose date or Booking Status fields need changing, and how many were checked.
// Milestone names in an Active Timeframe's brackets that aren't milestones in the file. They
// can't be guessed, so they're shown in pink to change by hand.
function unknownTimeframeMilestones(content) {
  const titles = milestoneTitles(content).map((title) => title.trim().toLowerCase());
  return parseTimeframes(parseHeader(content, []).timeframe.value, STORAGE_FORMAT)
    .ranges.flatMap((range) => (range.milestones || []).filter((name) => !titles.includes(name.toLowerCase())))
    .map((name) => ({ text: `Active Timeframe names "${name}", which isn't a milestone`, kind: 'error' }));
}

// Status tags the dashboard doesn't read as tasks, as they aren't on a checkbox in a
// milestone, a task list or (on Contacts and Events) a Tasks field. Each has to be moved or
// untagged by hand, so they're shown in pink.
function strayStatusProblems(content, statuses, allowed) {
  return findTodos(content, createMatcher(statuses))
    .filter((item) => !allowed.has(item.line))
    .map((item) => ({ text: `${item.status} on line ${item.line} isn't in a task list or milestone, so it isn't a task: "${item.text}"`, kind: 'error' }));
}

// Events whose fields need changes, then any status tags outside a Tasks field in Events.md
// or Contacts.md, a box for each file.
async function incompatibleEvents() {
  const statuses = await readStatuses();
  const page = NETWORKING.events;
  const content = await readIfExists(path.join(at().NETWORKING_DIR, page.file));
  const entries = content === null ? [] : parseEntries(content, page.level, isNetworkingField(page)).flatMap((s) => s.entries);
  const rows = entries
    .map((entry) => ({ entry, problems: eventFixes(entry).problems }))
    .filter(({ problems }) => problems.length)
    .map(({ entry, problems }) => ({ name: entry.title, line: entry.line, problems }));
  let checked = entries.length;
  for (const [name, networking] of Object.entries(NETWORKING)) {
    const text = await readIfExists(path.join(at().NETWORKING_DIR, networking.file));
    if (text === null) continue;
    checked++;
    const problems = strayStatusProblems(text, statuses, entryTaskLines(text, networking));
    if (problems.length) rows.push({ name: networking.file, page: name, problems });
  }
  return { checked, rows };
}

// Fix issues for one event: writes each field eventFixes could work out.
async function fixEvent(line, title) {
  const page = NETWORKING.events;
  const isField = isNetworkingField(page);
  return updateProjectFile(NETWORKING_PREFIX + 'events', page.file, (content) => {
    const entry = parseEntries(content, page.level, isField).flatMap((s) => s.entries).find((e) => e.line === line && e.title === title);
    if (!entry) return null;
    // Each change leaves the heading's line where it was, so the entry can be found again.
    return eventFixes(entry).fixes.reduce(
      (out, fix) => out && (fix.remove ? removeEntryField(out, page.level, isField, line, title, fix.remove) : setInlineField(out, page.level, isField, line, title, eventFieldTarget(fix.at), fix.value)),
      content
    );
  });
}

// What's wrong with one of a project's files. An extra file is only held to the project
// rules if it looks like it's meant to follow them. Otherwise it's left alone, as notes and
// other documents belong in a project's folder too.
function projectFileProblems(project, file, content, { tentacles, leaders }) {
  if (file !== primaryFile(project) && !hasDashboardStructure(content)) return [];
  return projectProblems(content, folderTentacle(project.name), tentacles, leaders, project.ongoing ? 'Ongoing' : 'Milestone');
}

// Every markdown file in a project folder that wouldn't work with the dashboard, any
// directory named in Options.csv that can't be used, any markdown loose in one of those
// directories, and how many of these were checked.
async function incompatibleProjects() {
  const [tentacles, leaders, projects, statuses] = await Promise.all([readTentacles(), readLeaders(), listProjects(), readStatuses()]);
  const rows = [];
  let checked = 0;
  for (const project of projects) {
    const { folder, directory } = project;
    const main = primaryFile(project);
    for (const file of project.files) {
      checked++;
      const content = await readProjectFile(project, file);
      // A project whose tentacle has gone is moved or archived once, from its main file. An
      // archived project can keep the tentacle it had.
      const problems = projectFileProblems(project, file, content, { tentacles, leaders }).filter((p) => p.choose !== 'tentacle' || (file === main && !isArchived(project)));
      problems.push(...strayStatusProblems(content, statuses, taskBlockLines(content)));
      problems.push(...unknownTimeframeMilestones(content));
      // Without a file named after the project, its main file is only a guess, so the
      // main file's row offers the folder's files to choose from.
      const missing = file === main && missingMainFile(project);
      if (missing) problems.unshift(missing);
      if (problems.length) rows.push({ folder, status: project.status, directory, file, additional: file !== main, archived: isArchived(project), files: missing && missing.kind === 'fixable' ? project.files : undefined, problems });
    }
  }
  for (const dir of parseProjectDirs(await readOptions())) {
    const error = dir.error || ((await isFolder(dir.fullPath)) ? null : "This directory is in Options.csv but doesn't exist");
    if (error) {
      checked++;
      rows.push({ name: dir.name, problems: [{ text: error, kind: 'error' }] });
      continue;
    }
    for (const file of await listMarkdown(dir.fullPath)) {
      checked++;
      rows.push({ name: `${dir.name}/${file}`, problems: [unknownMarkdown()] });
    }
  }
  for (const entry of await oldLeaderEntries()) {
    checked++;
    rows.push({ name: entry.title, archiveLine: entry.line, file: path.basename(at().ARCHIVE_FILE), problems: [OLD_LEADER_PROBLEM] });
  }
  return { checked, rows, leaders: leaders.map(({ id, name }) => ({ id, name })), tentacles: tentacleTree(tentacles).map(({ id, name, level }) => ({ id, name, level })) };
}

// Archive entries written before tentacles, whose leader is still called Owner.
const OLD_LEADER_PROBLEM = { text: `${OLD_LEADER_FIELD} should be ${LEADER_FIELD}`, kind: 'fixable' };
async function oldLeaderEntries() {
  const text = await readIfExists(at().ARCHIVE_FILE);
  if (text === null) return [];
  const old = Object.assign({}, ARCHIVE_FIELDS, { leader: OLD_LEADER_FIELD });
  const leaders = new Set(parseNamedEntries(text, ARCHIVE_FIELDS).filter((e) => e.fields.leader.line).map((e) => e.line));
  return parseNamedEntries(text, old).filter((e) => e.fields.leader.line && !leaders.has(e.line));
}

// Renames one archive entry's Owner field to Leader. `line` and `title` find the entry.
async function fixArchiveLeader(line, title) {
  const entry = (await oldLeaderEntries()).find((e) => e.line === line && e.title === title);
  if (!entry) return { code: 409, body: { error: 'That entry has changed in the file, so nothing was updated.' } };
  const content = await readIfExists(at().ARCHIVE_FILE);
  await writeFileSafely(at().ARCHIVE_FILE, renameOldLeader(content, entry.fields.leader.line));
  return { code: 200, body: { ok: true } };
}

// The name a project's main file should have, from the title in its folder name.
const mainFileName = (project) => `${projectTitle(project.name)}.md`;

// A problem if no file is named after the project. Fix issues can rename one of its files,
// unless the title can't be a file name.
function missingMainFile(project) {
  if (namedFile(project.name, project.files)) return null;
  const wanted = mainFileName(project);
  const kind = projectTitleError(fileTitle(wanted), 'name') ? 'error' : 'fixable';
  return { text: `No file called "${wanted}", so "${primaryFile(project)}" is used as the main file`, kind, choose: 'main' };
}

// Renames `file` to the project's main file name, along with its change logs so its
// history follows it.
async function renameToMain(project, file) {
  const target = mainFileName(project);
  if (project.files.some((f) => f.toLowerCase() === target.toLowerCase())) return { code: 409, body: { error: `This folder already has a file called "${target}".` } };
  const from = path.join(project.fullPath, file);
  const to = path.join(project.fullPath, target);
  try {
    await fs.promises.access(to);
    return { code: 409, body: { error: `This folder already has a file called "${target}".` } };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  await renameWithLogs(project.fullPath, file, target);
  return null;
}

// Renames a markdown file in `dir`, and every computer's change log for it, so its Changelog
// carries on under the new name.
async function renameWithLogs(dir, file, target) {
  await disk.rename(path.join(dir, file), path.join(dir, target));
  const prefixLength = logName(file, '').length - '.log'.length;
  for (const name of (await fs.promises.readdir(dir)).filter(isLogOf(file))) {
    const device = name.slice(prefixLength, -'.log'.length);
    await disk.rename(path.join(dir, name), path.join(dir, logName(target, device))).catch((err) => {
      console.error(`Could not rename the change log ${name}:`, err.message);
    });
  }
}

// ---------- core files ----------

// Each old name in lib/renames.js is listed on Compatibility's Core files page, and Fix issues
// renames it. A file's change logs are renamed with it, and the old name in its `# ` title is
// changed to the new one. Old names aren't read, so until then that file or folder is missing.
const renameDir = (rule) => renameDirIn(rule, currentRoot(), at());
const renameLocation = (rule) => (rule.where === 'root' ? '' : path.basename(renameDir(rule)));

// Colours.csv rows still named after a hue. They're ignored, so those colours come from the
// stylesheet until the rows are renamed.
async function oldColourNames() {
  const text = await readIfExists(at().COLOURS_FILE);
  if (text === null) return [];
  const names = new Set(parseColours(text).map((row) => row.name));
  return RENAMED_COLOURS.filter(([from]) => names.has(from));
}

// The old TASKLISTS option named the ## headings that were task lists. Each is now marked
// with **Task List**: Yes under its heading instead, so the option isn't read.
const oldTaskLists = async () => {
  const { TASKLISTS } = await readOptions();
  return TASKLISTS === undefined ? null : splitList(TASKLISTS);
};

// Marks the headings TASKLISTS named in every project and tentacle file, then takes the
// option out of Options.csv.
async function convertTaskLists() {
  const names = await oldTaskLists();
  if (!names) return NOT_FOUND;
  const tentacles = await readTentacles();
  const files = [];
  for (const project of await listProjects()) for (const file of project.files) files.push([project.folder, file]);
  for (const tentacle of tentacles) {
    const place = tentaclePlace(tentacles, tentacle.id);
    if (place) for (const file of await tentacleFiles(place.dir)) files.push([TENTACLE_PREFIX + tentacle.id, file]);
  }
  for (const [folder, file] of files) await updateProjectFile(folder, file, (content) => markTaskLists(content, names));
  await writeFileSafely(at().OPTIONS_FILE, removeOptionRow(await readText(at().OPTIONS_FILE), 'TASKLISTS'));
  return { code: 200, body: { ok: true } };
}

async function incompatibleCoreFiles() {
  const rows = [];
  const taskLists = await oldTaskLists();
  if (taskLists) {
    const named = taskLists.length ? ' (' + taskLists.join(', ') + ')' : '';
    const text = `Options.csv still has TASKLISTS${named}, which is no longer used: a task list is now a ## heading with **Task List**: Yes under it. Until then those headings are plain Scratchpad blocks. Fix issues marks every heading it names in your project and tentacle files, then removes it from Options.csv`;
    rows.push({ key: 'tasklists', name: 'TASKLISTS', file: 'Options.csv', directory: '_Options', href: 'options.html', problems: [{ text, kind: 'fixable' }] });
  }
  const colours = await oldColourNames();
  if (colours.length) {
    const list = colours.map(([from, to]) => `${from} (now ${to})`).join(', ');
    const text = `Colours.csv still uses the old colour names ${list}. Those rows are ignored, so the dashboard uses its own colours for them until they're renamed. Fix issues renames them and adds on-highlight, the colour of text on a highlight, which used to be the border colour`;
    rows.push({ key: 'colours', name: 'Colours.csv', file: 'Colours.csv', directory: '_Options', href: 'options.html?tab=colours', problems: [{ text, kind: 'fixable' }] });
  }
  for (const rule of RENAMED) {
    const dir = renameDir(rule);
    if (!fs.existsSync(path.join(dir, rule.from))) continue;
    const both = fs.existsSync(path.join(dir, rule.to));
    const problem = both
      ? { text: `Both ${rule.from} and ${rule.to} exist. Move anything you still need from ${rule.from} into ${rule.to}, then delete ${rule.from}`, kind: 'error' }
      : { text: `${rule.from} should be called ${rule.to}, as ${rule.why}. It isn't read under its old name`, kind: 'fixable' };
    rows.push({ key: rule.key, name: rule.from, file: rule.from, directory: renameLocation(rule), href: rule.href, problems: [problem] });
  }
  return { checked: RENAMED.length + 2, rows };
}

async function fixCoreFile(key, file) {
  if (key === 'tasklists') return file === 'Options.csv' ? convertTaskLists() : { code: 400, body: { error: 'Invalid request' } };
  if (key === 'colours') {
    if (file !== 'Colours.csv') return { code: 400, body: { error: 'Invalid request' } };
    const defaults = parseColours((await readIfExists(DEFAULT_COLOURS_FILE)) || '');
    return editLabelFile(at().COLOURS_FILE, 'Name,Colour,Used for', (text) => renameColourRows(text, defaults), {});
  }
  const rule = renamed(key);
  if (!rule || rule.from !== file) return { code: 400, body: { error: 'Invalid request' } };
  const dir = renameDir(rule);
  if (!fs.existsSync(path.join(dir, rule.from))) return NOT_FOUND;
  if (fs.existsSync(path.join(dir, rule.to))) return { code: 409, body: { error: `${rule.to} already exists, so ${rule.from} wasn't renamed.` } };
  if (rule.folder) {
    try {
      await disk.rename(path.join(dir, rule.from), path.join(dir, rule.to));
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      return { code: 409, body: { error: `${rule.from} is in use by another program, so it couldn't be renamed. Close anything using it and try again.` } };
    }
    return { code: 200, body: { ok: true } };
  }
  const content = await readIfExists(path.join(dir, rule.from));
  await renameWithLogs(dir, rule.from, rule.to);
  if (!rule.title) return { code: 200, body: { ok: true } };
  const [before, after] = rule.title;
  // The old name is swapped wherever it appears in the file's `# ` title, so "# Leads list"
  // becomes "# Contacts list".
  const retitled = content.replace(new RegExp(`^(\\uFEFF?#[ \\t].*?)\\b${before}\\b`, 'm'), `$1${after}`);
  if (retitled !== content) await writeFileSafely(path.join(dir, rule.to), retitled);
  return { code: 200, body: { ok: true } };
}

// Inventory files whose headings need changing, or whose rows break the rules the Inventory
// pages keep to. Only headings can be fixed: rows need someone to decide what they meant.
async function incompatibleInventory() {
  // Rows naming an archived tentacle are history, not mistakes.
  const [tables, tentacles, archived] = await Promise.all([readTables(), readTentacles(), readArchivedTentacleIds()]);
  const rows = rowProblems(tables, tentacles.map((t) => t.id).concat(archived));
  const found = INVENTORY_NAMES.filter((name) => !tables[name].missing).map((name) => ({
    key: name,
    name: INVENTORY_TABLES[name].title,
    file: INVENTORY_TABLES[name].file,
    directory: '_Inventory',
    href: 'inventory.html?table=' + name,
    problems: headingProblems(tables[name].columns, name).concat(rows[name].map((text) => ({ text, kind: 'error' }))),
  }));
  return { checked: found.length, rows: found.filter((row) => row.problems.length) };
}

async function fixInventoryFile(name, file) {
  if (!Object.hasOwn(INVENTORY_TABLES, name) || INVENTORY_TABLES[name].file !== file) return { code: 400, body: { error: 'Invalid request' } };
  const text = await readIfExists(tablePath(name));
  if (text === null) return NOT_FOUND;
  const fixed = fixHeadings(text, name);
  if (fixed !== text) await writeFileSafely(tablePath(name), fixed);
  return { code: 200, body: { ok: true } };
}

// What's wrong with one of a tentacle's files, by the same rule as projectFileProblems.
function tentacleFileProblems(tentacle, files, file, content) {
  if (file !== primaryTentacleFile(tentacle, files) && !hasDashboardStructure(content)) return [unknownMarkdown()];
  return tentacleProblems(content);
}

// Every tentacle file that wouldn't work with the dashboard, any markdown loose in
// the tentacles' folder, and how many of these were checked.
async function incompatibleTentacles() {
  const [tentacles, statuses] = await Promise.all([readTentacles(), readStatuses()]);
  const rows = [];
  let checked = tentacles.length;
  for (const tentacle of tentacles) {
    const place = tentaclePlace(tentacles, tentacle.id);
    if (!place) {
      rows.push({ name: tentacle.name, problems: [{ text: `Parent "${tentacle.parent}" isn't in Tentacles.csv`, kind: 'error' }] });
      continue;
    }
    const expected = `${tentacle.name}.md`;
    const files = await tentacleFiles(place.dir);
    if (!files.length) {
      // A name from a hand-edited Tentacles.csv might not be usable as a file name.
      const kind = projectTitleError(tentacle.name, 'name') ? 'error' : 'fixable';
      rows.push({ id: tentacle.id, name: tentacle.name, problems: [{ text: `No markdown file at ${path.basename(at().TENTACLE_DIR)}/${place.chain.join('/')}/${expected}`, kind }] });
      continue;
    }
    const file = primaryTentacleFile(tentacle, files);
    const content = await readText(path.join(place.dir, file));
    const problems = tentacleFileProblems(tentacle, files, file, content);
    problems.push(...strayStatusProblems(content, statuses, taskBlockLines(content)));
    if (file !== expected) problems.push({ text: `File is called "${file}", but Tentacles.csv expects "${expected}"`, kind: 'unexpected' });
    if (problems.length) rows.push({ id: tentacle.id, name: tentacle.name, file, problems });
    for (const extra of files.filter((f) => f !== file)) {
      checked++;
      const extraContent = await readText(path.join(place.dir, extra));
      const found = tentacleFileProblems(tentacle, files, extra, extraContent);
      found.push(...strayStatusProblems(extraContent, statuses, taskBlockLines(extraContent)));
      if (found.length) rows.push({ id: tentacle.id, name: tentacle.name, file: extra, additional: true, problems: found });
    }
  }
  const loose = (await tentacleFiles(at().TENTACLE_DIR)).filter((file) => file !== path.basename(at().REPORTS_FILE));
  for (const file of loose) rows.push({ name: `${path.basename(at().TENTACLE_DIR)}/${file}`, problems: [unknownMarkdown()] });
  // Other folders inside the tentacles' folders are left alone: the dashboard sits on top of
  // working folders, which can hold anything.
  return { checked: checked + loose.length, rows };
}

// Fix issues for one of a project's files. `main` is the file chosen to become the main one
// when none is named after the project: it's renamed, then fixed in place of `requested`.
// `leader` is the leader chosen for the Leader field. Without one, a new Leader field is only
// filled in when there's just one leader it could be.
async function fixProject(folder, requested, main, leader) {
  const [tentacles, leaders] = await Promise.all([readTentacles(), readLeaders()]);
  const findProject = async () => (await listProjects()).find((p) => p.folder === folder);
  let project = await findProject();
  if (!project) return NOT_FOUND;
  let file = requested || primaryFile(project);
  if (!project.files.includes(file)) return NOT_FOUND;
  if (leader && !leaders.some((l) => l.id === leader)) return { code: 400, body: { error: `"${leader}" isn't in Leaders.csv.` } };
  if (main && missingMainFile(project)) {
    if (!project.files.includes(main)) return NOT_FOUND;
    const refused = await renameToMain(project, main);
    if (refused) return refused;
    project = await findProject();
    file = primaryFile(project);
  }
  const tentacleId = folderTentacle(project.name);
  const folderTitle = tentacles.some((o) => o.id === tentacleId) ? `${tentacleId} ${projectTitle(project.name)}` : project.name.replace(STATUS_PREFIX, '').replace(/_/g, ' ');
  const details = {
    title: file === primaryFile(project) ? folderTitle : fileTitle(file),
    leader: leader || (leaders.length === 1 ? leaders[0].id : ''),
    projectType: project.ongoing ? 'Ongoing' : 'Milestone',
  };
  return updateProjectFile(folder, file, (content) => applyFixes(content, projectFileProblems(project, file, content, { tentacles, leaders }), details));
}

// Fix issues for a tentacle: creates its file if it has none, or fills in the one asked for.
async function fixTentacle(id, requested) {
  const tentacles = await readTentacles();
  const place = tentaclePlace(tentacles, id);
  if (!place) return NOT_FOUND;
  const { tentacle, dir } = place;
  const files = await tentacleFiles(dir);
  if (files.length) {
    const main = primaryTentacleFile(tentacle, files);
    const file = requested || main;
    if (!files.includes(file)) return NOT_FOUND;
    return updateProjectFile(TENTACLE_PREFIX + id, file, (content) =>
      applyFixes(content, tentacleFileProblems(tentacle, files, file, content), { title: file === main ? tentacle.name : fileTitle(file), tentacle: '' })
    );
  }
  const error = projectTitleError(tentacle.name, 'name');
  if (error) return { code: 400, body: { error } };
  await writeTentacleFile(dir, tentacle.name);
  return { code: 200, body: { ok: true } };
}

// An event is found by its heading's line, sent as `key`, with its title as `file`.
const fixCompatibility = ({ type, key, file, main, leader }) => {
  // An archive entry is found by its heading's line, sent as archive:LINE, with its title as `file`.
  const archived = type === 'projects' && /^archive:([1-9]\d*)$/.exec(key);
  if (archived) return file ? fixArchiveLeader(Number(archived[1]), file) : { code: 400, body: { error: 'Invalid request' } };
  if (type === 'projects') return fixProject(key, file, main, leader);
  if (type === 'events') return /^[1-9]\d*$/.test(key) && file ? fixEvent(Number(key), file) : { code: 400, body: { error: 'Invalid request' } };
  if (type === 'core') return fixCoreFile(key, file);
  if (type === 'inventory') return fixInventoryFile(key, file);
  return fixTentacle(key, file);
};

module.exports = {
  incompatibleEvents,
  incompatibleProjects,
  incompatibleCoreFiles,
  incompatibleTentacles,
  incompatibleInventory,
  fixCompatibility,
  renameWithLogs,
};
