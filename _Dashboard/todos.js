// Finds status-prefixed todo items in markdown. Pure functions, no dependencies.
'use strict';

// The rules the pages share: priority tokens, checkbox rows, timeframes, cancelled rows.
const { RENAMED_COLOURS } = require('./lib/renames');
const { PRIORITY_TOKEN, RECUR_VALUE, CHECKBOX_ROW, isCancelled, indentOf, timeframeEntries, splitTimeframe, timeframeText, dependencyEntries, dependencyText, isTaskListSection } = require('./public/js/rules');

// The status types are fixed. Status names always come from _Options/Status.csv.
const TYPE_MARKS = { UNASSIGNED: ' ', ASSIGNED: '/', WAITING: '-', DONE: 'x', ARCHIVED: 'x' };
const NEXT_TYPE = { UNASSIGNED: 'ASSIGNED', ASSIGNED: 'DONE', WAITING: 'DONE', DONE: 'ARCHIVED' };
const STATUS_TYPES = Object.keys(TYPE_MARKS);

// Dates are always stored this way. DATEFORMAT only affects how the browser shows them.
const STORAGE_FORMAT = 'YYYY-MM-DD';

// A priority is an org-style [#A] token straight after the status. No token means no priority.
// R is a recurring task, written with how often it comes round (PRIORITY_TOKEN in rules.js).
const PRIORITIES = ['A', 'B', 'C'];

// A YYYY-MM-DD date moved on by `count` days, weeks, months or years (`unit` D, W, M or Y).
// Months and years keep the day of the month where they can, and otherwise use the month's
// last day, so 31 January plus a month is the end of February.
function addPeriod(date, count, unit) {
  const [y, m, d] = date.split('-').map(Number);
  let when;
  if (unit === 'D' || unit === 'W') {
    when = new Date(Date.UTC(y, m - 1, d + count * (unit === 'W' ? 7 : 1)));
  } else {
    const months = (m - 1) + count * (unit === 'Y' ? 12 : 1);
    const lastDay = new Date(Date.UTC(y, months + 1, 0)).getUTCDate();
    when = new Date(Date.UTC(y, months, Math.min(d, lastDay)));
  }
  return when.toISOString().slice(0, 10);
}

// Org-style planning lines directly under an item, e.g. "  CLOSED: [2026-09-03 Thu 14:10]".
const PLANNING_LINE = /^\s*(?:CLOSED|SCHEDULED|DEADLINE):/;
const PLANNING_DATE = /(CLOSED|SCHEDULED|DEADLINE):\s*[[<]([^\]>]*)[\]>]/g;

// Minimal CSV reader: handles quoted fields, escaped quotes, CRLF/LF and a BOM.
function parseCsv(text) {
  const src = String(text).replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// Turns Status.csv text into [{ type, name, next }], in file order, first definition
// winning. Rows whose type isn't one of the fixed types are ignored.
function parseStatuses(csvText) {
  const rows = parseCsv(csvText);
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const typeCol = header.indexOf('type');
  const nameCol = header.indexOf('name');
  if (typeCol === -1 || nameCol === -1) return [];
  const nextCol = header.indexOf('next');

  const seen = new Set();
  const statuses = [];
  for (const row of rows.slice(1)) {
    const type = (row[typeCol] || '').trim();
    const name = (row[nameCol] || '').trim();
    if (!Object.keys(TYPE_MARKS).includes(type) || !name || seen.has(name)) continue;
    seen.add(name);
    statuses.push({ type, name, next: (row[nextCol] || '').trim() });
  }
  return statuses;
}

// Reads a label file into [{ id, name }], in file order. `idHeader` names the column
// holding what gets written to the markdown; `Name` is what the dashboard shows. Each
// column in `extras` is added to the result under its lowercase header.
function parseLabelList(csvText, idHeader, extras = []) {
  const rows = parseCsv(csvText);
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idCol = header.indexOf(idHeader);
  const nameCol = header.indexOf('name');
  if (idCol === -1 || nameCol === -1) return [];
  return rows
    .slice(1)
    .map((row) => {
      const item = { id: (row[idCol] || '').trim(), name: (row[nameCol] || '').trim() };
      for (const extra of extras) item[extra] = (row[header.indexOf(extra)] || '').trim();
      return item;
    })
    .filter((o) => o.id)
    .map((o) => Object.assign(o, { name: o.name || o.id }));
}

const parseTentacles = (csvText) => parseLabelList(csvText, 'id', ['parent']);
const parseLeaders = (csvText) => parseLabelList(csvText, 'tag');

// A colour as stored: "#" and six lowercase hex digits. Accepts it with or without the "#".
// Returns null if it isn't a 6 character hex value.
function normaliseHex(value) {
  const match = value.trim().match(/^#?([0-9a-f]{6})$/i);
  return match ? `#${match[1].toLowerCase()}` : null;
}

// Colours.csv as rows of { name, colour, usedFor }.
function parseColours(csvText) {
  const rows = parseCsv(csvText);
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const column = (row, name) => (row[header.indexOf(name)] || '').trim();
  return rows
    .slice(1)
    .map((row) => ({ name: column(row, 'name'), colour: column(row, 'colour'), usedFor: column(row, 'used for') }))
    .filter((row) => row.name);
}

// The stylesheet that applies a colours file (Colours.csv or a theme). A row with a bad name or
// colour, or one of the old hue names, is left out, so that colour falls back to style.css.
// Form controls, scrollbars and the logo follow the page: light on a light background. With `square`
// (CORNERS set to SQUARE), every corner size is 0 apart from circles.
const OLD_COLOUR_NAMES = new Set(RENAMED_COLOURS.map(([from]) => from));
function themeStylesheet(rows, { square = false } = {}) {
  const usable = rows.filter((row) => /^[a-z][a-z0-9-]*$/.test(row.name) && !OLD_COLOUR_NAMES.has(row.name) && normaliseHex(row.colour));
  const bg = usable.find((row) => row.name === 'bg');
  const lines = usable.map((row) => `  --${row.name}: ${normaliseHex(row.colour)};`);
  if (bg && isLight(normaliseHex(bg.colour))) lines.unshift('  color-scheme: light;', '  --logo-filter: invert(1) hue-rotate(180deg);');
  else if (bg) lines.unshift('  color-scheme: dark;');
  if (square) lines.push(...['radius', 'radius-sm', 'radius-xs', 'radius-hair', 'radius-pill'].map((name) => `  --${name}: 0;`));
  return `:root {\n${lines.join('\n')}\n}\n`;
}

// True for a colour nearer white than black, by its relative luminance.
function isLight(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18;
}

// Renames Colours.csv rows that still have an old hue name. A renamed row takes its new
// description from `defaults` (the shipped Colours.csv's rows), and on-highlight, which used to
// be the border colour, is added with the border's value if the file hasn't got it. A row
// whose new name is already there is dropped, as the newer row wins.
function renameColourRows(csvText, defaults) {
  return editCsv(csvText, ['name', 'colour', 'used for'], (rows, col) => {
    const names = () => new Set(rows.map((row) => row[col.name].trim()));
    const usedFor = (name) => (defaults.find((d) => d.name === name) || {}).usedFor || '';
    for (const [from, to] of RENAMED_COLOURS) {
      const at = rows.findIndex((row) => row[col.name].trim() === from);
      if (at === -1) continue;
      if (names().has(to)) {
        rows.splice(at, 1);
        continue;
      }
      rows[at][col.name] = to;
      rows[at][col['used for']] = usedFor(to);
    }
    if (!names().has('on-highlight')) {
      const border = rows.find((row) => row[col.name].trim() === 'border');
      const row = rows[0] ? rows[0].map(() => '') : Object.values(col).map(() => '');
      row[col.name] = 'on-highlight';
      row[col.colour] = border ? border[col.colour] : '#2a2a2a';
      row[col['used for']] = usedFor('on-highlight');
      rows.splice(border ? rows.indexOf(border) + 1 : rows.length, 0, row);
    }
    return null;
  });
}

// Turns Options.csv text into a { OPTION: value } object.
function parseOptions(csvText) {
  const rows = parseCsv(csvText);
  if (!rows.length) return {};
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const keyCol = header.indexOf('option');
  const valueCol = header.indexOf('value');
  if (keyCol === -1 || valueCol === -1) return {};
  const options = {};
  for (const row of rows.slice(1)) {
    const key = (row[keyCol] || '').trim();
    if (key) options[key] = (row[valueCol] || '').trim();
  }
  return options;
}

// Guarantees every type has a status, so nothing breaks if the CSV is missing, empty or
// leaves a type out. A missing type gets a status named after itself.
function withDefaultStatuses(statuses) {
  const result = statuses.slice();
  for (const type of Object.keys(TYPE_MARKS)) {
    if (!result.some((s) => s.type === type) && !result.some((s) => s.name === type)) {
      result.push({ type, name: type, next: '' });
    }
  }
  return result;
}

// Adds `advance`: the status a one-click transition moves to. That's the CSV's Next value
// if it names a known status, else the first status of the next type in the sequence
// (skipping types with no statuses), else null at the end of the sequence.
function withAdvance(statuses) {
  const names = new Set(statuses.map((s) => s.name));
  return statuses.map((s) => {
    let advance = null;
    if (names.has(s.next) && s.next !== s.name) {
      advance = s.next;
    } else {
      for (let type = NEXT_TYPE[s.type]; type && !advance; type = NEXT_TYPE[type]) {
        const first = statuses.find((c) => c.type === type);
        if (first) advance = first.name;
      }
    }
    return { type: s.type, name: s.name, advance };
  });
}

// Returns the document's lines with everything inside comments blanked out, so line
// numbers and character offsets still match the file. Comment forms: <!-- html -->, %% obsidian %% and
// #+BEGIN_COMMENT blocks. Fenced code is blanked too, and comment markers inside code
// (fenced or inline) don't open a comment.
function stripComments(markdown) {
  const lines = String(markdown).replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  let closer = null; // '-->' or '%%' while inside a multi-line comment
  let fence = null;
  let inOrgBlock = false;

  return lines.map((line) => {
    if (inOrgBlock) {
      if (/^\s*#\+END_COMMENT\b/i.test(line)) inOrgBlock = false;
      return '';
    }
    if (!closer) {
      if (fence) {
        const close = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
        if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
        return '';
      }
      const open = line.match(/^\s{0,3}(`{3,}|~{3,})/);
      if (open) {
        fence = open[1];
        return '';
      }
      if (/^\s*#\+BEGIN_COMMENT\b/i.test(line)) {
        inOrgBlock = true;
        return '';
      }
    }

    let visible = '';
    let i = 0;
    while (i < line.length) {
      if (closer) {
        const end = line.indexOf(closer, i);
        if (end === -1) return visible;
        const stop = end + closer.length;
        visible += ' '.repeat(stop - i);
        i = stop;
        closer = null;
      } else if (line.startsWith('<!--', i)) {
        closer = '-->';
        visible += ' '.repeat(4);
        i += 4;
      } else if (line.startsWith('%%', i)) {
        closer = '%%';
        visible += ' '.repeat(2);
        i += 2;
      } else if (line[i] === '`') {
        // Copy an inline code span whole; an unmatched backtick is just a character.
        const run = line.slice(i).match(/^`+/)[0];
        const end = line.indexOf(run, i + run.length);
        const stop = end === -1 ? i + run.length : end + run.length;
        visible += line.slice(i, stop);
        i = stop;
      } else {
        visible += line[i++];
      }
    }
    return visible;
  });
}

// One markdown line-opener at a time: indent, quote, heading, bullet, number, checkbox, emphasis.
const LINE_OPENER = /^(?:\s+|>\s*|#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|\[[ xX/-]\](?:\s+|$)|\*\*|__|\*(?=\S)|_(?=\S))/;

// Matches any of `names` at the start of a string. Case-sensitive and whole-word, so
// "Alex has…" and "HOME_DIR" are not keywords. Returns null if there are no names.
function keywordRegex(names) {
  if (!names.length) return null;
  const alternatives = [...names]
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
  return new RegExp('^(' + alternatives.join('|') + ')(?![\\p{L}\\p{N}\'’-]|_[\\p{L}\\p{N}])', 'u');
}

// `scope`, if given, limits where a status counts: `allowed(markdown)` gives the set of lines
// where it does, and `strict` leaves out everything else, plain checkboxes too. Without a
// scope every line counts, as edits by line need.
function createMatcher(statuses, scope) {
  const types = new Map(statuses.map((s) => [s.name, s.type]));
  const keyword = keywordRegex([...types.keys()]);

  // Returns the line's status and/or checkbox, or null if it has neither. An untagged
  // checkbox only counts in a list item; `start` is then where a keyword would be inserted.
  const match = (line) => {
    let rest = line;
    let mark = null;
    let markAt = -1;
    let afterBox = -1;
    let listed = false;
    let contentAt = 0; // where the row's own content starts, including any bold or italics
    let emphasised = false;
    for (let m = rest.match(LINE_OPENER); m; m = rest.match(LINE_OPENER)) {
      const offset = line.length - rest.length;
      if (/^(?:\*\*|__|\*|_)$/.test(m[0])) emphasised = true;
      else if (!emphasised) contentAt = offset + m[0].length;
      const box = m[0].match(/^\[(.)\]/);
      if (box && mark === null) {
        mark = box[1].toLowerCase();
        markAt = offset + 1;
        afterBox = offset + m[0].length;
      } else if (mark === null && /^(?:[-*+]|\d+[.)])\s/.test(m[0])) {
        listed = true;
      }
      rest = rest.slice(m[0].length);
    }
    const hit = keyword && rest.match(keyword);
    if (!hit) {
      if (mark === null || !listed) return null;
      const editText = line.slice(afterBox).trimEnd();
      return {
        status: null,
        type: null,
        mark,
        markAt,
        start: afterBox,
        textAt: afterBox,
        editText,
        contentAt,
        contentEnd: line.trimEnd().length,
        cancelled: isCancelled(editText),
      };
    }
    const start = line.length - rest.length;
    const nameEnd = start + hit[0].length;
    const afterName = rest.slice(hit[0].length);
    const token = afterName.match(PRIORITY_TOKEN);
    const remainder = (token ? afterName.slice(token[0].length) : afterName).replace(
      /^(?:\*\*|__|\*|_)?\s*(?:[:–—-]\s*)?(?:(?:\*\*|__|\*|_)(?=\s|$))?/,
      ''
    );
    const text = remainder.trim();
    return {
      status: hit[1],
      type: types.get(hit[1]),
      text,
      editText: text,
      textAt: line.length - remainder.trimStart().length,
      contentAt,
      contentEnd: line.trimEnd().length,
      cancelled: false,
      mark,
      markAt,
      start,
      // A recurring task's priority is R, with its period in `recur`.
      priority: token ? token[2][0] : null,
      recur: token && token[3] ? { count: Number(token[3]), unit: token[4] } : null,
      priorityAt: token ? nameEnd + token[1].length : -1,
      priorityLength: token ? token[0].length - token[1].length : 0,
      priorityInsert: nameEnd + afterName.match(/^(?:\*\*|__|\*|_)?/)[0].length,
    };
  };
  return Object.assign(match, { scope: scope || null });
}

// The lines of a project or tentacle file where a status counts: checkbox rows under a ###
// milestone in ## Milestones, or under a ## heading marked **Task List**: Yes.
function taskBlockLines(markdown) {
  const lines = stripComments(markdown);
  const allowed = new Set();
  let area = null; // 'milestones' or 'list' while inside one
  let inMilestone = false;
  lines.forEach((line, i) => {
    const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      if (level <= 2) {
        area = level === 2 && /^milestones?$/i.test(heading[2]) ? 'milestones' : level === 2 && isTaskListSection(lines, i) ? 'list' : null;
        inMilestone = false;
      } else if (area === 'milestones' && level === 3) {
        inMilestone = true;
      }
      return;
    }
    if ((area === 'list' || inMilestone) && CHECKBOX_ROW.test(line)) allowed.add(i + 1);
  });
  return allowed;
}

function planningDates(lines, idx) {
  const dates = [];
  for (let i = idx + 1; i < lines.length && PLANNING_LINE.test(lines[i]); i++) {
    for (const m of lines[i].matchAll(PLANNING_DATE)) dates.push({ kind: m[1], value: m[2].trim() });
  }
  return dates;
}

// The page title is the first H1 that isn't inside a comment or code block.
function titleIndex(lines) {
  return lines.findIndex((l) => /^#\s+\S/.test(l));
}

// Every line with a status or checkbox in one document, with 1-based line numbers.
// The page title is never a todo.
// A matcher with a scope only finds statuses on its allowed lines. A status elsewhere is read
// as a plain checkbox if it's on one, or else as nothing.
function scanLines(markdown, match) {
  const lines = stripComments(markdown);
  const title = titleIndex(lines);
  const scope = match.scope;
  const allowed = scope ? scope.allowed(markdown) : null;
  const plain = scope ? createMatcher([]) : null;
  const items = [];
  lines.forEach((line, idx) => {
    if (idx === title) return;
    const inside = !allowed || allowed.has(idx + 1);
    if (!inside && scope.strict) return;
    let item = match(line);
    if (item && item.status && !inside) item = plain(line);
    // `outside` marks a box that's only a tick box, not a task, so ticking it adds no status.
    if (item) items.push(Object.assign(item, { line: idx + 1, dates: planningDates(lines, idx) }, scope && !inside ? { outside: true } : {}));
  });
  return items;
}

// Applies `edit` to one line, leaving every other byte, including line endings, alone.
function editLine(markdown, lineNo, edit) {
  const bom = markdown.startsWith('﻿') ? '﻿' : '';
  const parts = markdown.slice(bom.length).split(/(\r\n?|\n)/); // text, ending, text, ending…
  const idx = (lineNo - 1) * 2;
  parts[idx] = edit(parts[idx]);
  return bom + parts.join('');
}

// The lines that tag someone, as { line, text }: their tag from Leaders.csv, such as #Quacken, in
// any case, with the spaces in a longer name optional. A line naming a Leader isn't a mention,
// nor is a # inside a link, code or a comment.
const LEADER_LINE = /^\s*\*\*\s*(?:leader|owner)\s*(?:\*\*\s*:|:\s*\*\*)/i;
function mentionPattern(tag) {
  const words = tag.replace(/^#/, '').trim().split(/\s+/); // letters and numbers only (leaderTag)
  return new RegExp('(?<![\\p{L}\\p{N}_#/&[|])#' + words.map((w) => w.replace(/[^\p{L}\p{N}\p{M}]/gu, '.')).join('[ _-]?') + '(?![\\p{L}\\p{N}_-])', 'iu');
}
function findMentions(markdown, tag) {
  const pattern = mentionPattern(tag);
  return stripComments(markdown).flatMap((line, i) => {
    if (LEADER_LINE.test(line) || !pattern.test(line.replace(/(`+)[^`]*\1/g, ' '))) return [];
    return [{ line: i + 1, text: line.replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[.\]\s*)?)?/, '').trim() }];
  });
}

// Only the lines that start with a named status.
function findTodos(markdown, match) {
  return scanLines(markdown, match).filter((i) => i.status);
}

// Sets one line's status to `to`, and its checkbox (if any) to the mark for that status's
// type. `from` is null for an untagged checkbox, where the keyword gets inserted.
// Returns null if the line has changed.
function replaceStatus(markdown, lineNo, from, to, statuses) {
  const target = statuses.find((s) => s.name === to);
  const item = scanLines(markdown, createMatcher(statuses)).find((i) => i.line === lineNo);
  if (!target || !item || item.status !== from) return null;

  return editLine(markdown, lineNo, (line) => {
    let text = line;
    // The keyword sits after the checkbox, so changing it first keeps markAt valid.
    if (from) {
      text = text.slice(0, item.start) + to + text.slice(item.start + from.length);
    } else {
      const rest = text.slice(item.start);
      const gap = /\s/.test(text[item.start - 1]) ? '' : ' ';
      text = text.slice(0, item.start) + gap + to + (rest ? ' ' : '') + rest;
    }
    const mark = TYPE_MARKS[target.type];
    if (item.mark !== null && item.mark !== mark) {
      text = text.slice(0, item.markAt) + mark + text.slice(item.markAt + 1);
    }
    return text;
  });
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');

// An org-style timestamp, e.g. [2026-11-08 Sun 14:10], or date-only without the time.
function closedStamp(date, withTime = true) {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${WEEKDAYS[date.getDay()]}`;
  return `[${day}${withTime ? ` ${pad(date.getHours())}:${pad(date.getMinutes())}` : ''}]`;
}

// Sets a row's CLOSED date: updates an existing one, or adds a line after the row's other
// planning lines, indented to sit under the row.
function setClosed(markdown, lineNo, stamp) {
  const visible = stripComments(markdown);
  let last = lineNo;
  for (; last < visible.length && PLANNING_LINE.test(visible[last]); last++) {
    const found = visible[last].match(/CLOSED:\s*\[[^\]]*\]/);
    if (found) {
      const start = found.index;
      return editLine(markdown, last + 1, (text) => text.slice(0, start) + `CLOSED: ${stamp}` + text.slice(start + found[0].length));
    }
  }
  return insertLine(markdown, last, `${visible[lineNo - 1].match(/^\s*/)[0]}  CLOSED: ${stamp}`);
}

// Sets, changes or (with a null `date`) removes a row's SCHEDULED or DEADLINE date. The date
// is YYYY-MM-DD, and a new one goes on its own line after the row's other planning lines.
function setPlanningDate(markdown, lineNo, kind, date) {
  const visible = stripComments(markdown);
  const stamp = date && `${kind}: <${closedStamp(new Date(`${date}T12:00:00`), false).slice(1, -1)}>`;
  const existing = new RegExp(`${kind}:\\s*[<[][^\\]>]*[\\]>]`);
  let last = lineNo;
  for (; last < visible.length && PLANNING_LINE.test(visible[last]); last++) {
    const found = visible[last].match(existing);
    if (!found) continue;
    const at = found.index;
    const end = at + found[0].length;
    if (stamp) return editLine(markdown, last + 1, (text) => text.slice(0, at) + stamp + text.slice(end));
    if (visible[last].replace(found[0], '').trim() === '') return removeLine(markdown, last + 1);
    return editLine(markdown, last + 1, (text) => (text.slice(0, at) + text.slice(end).trimStart()).trimEnd());
  }
  return stamp ? insertLine(markdown, last, `${visible[lineNo - 1].match(/^\s*/)[0]}  ${stamp}`) : markdown;
}

// Removes one whole line, keeping every other line ending.
function removeLine(markdown, lineNo) {
  const eol = (markdown.match(/\r\n?|\n/) || ['\n'])[0];
  const lines = markdown.split(/\r\n?|\n/);
  lines.splice(lineNo - 1, 1);
  return lines.join(eol);
}

// The last line nested under a row: the lines after it indented further, up to the next
// line that isn't, or a heading. Blank lines in between don't end it.
function lastNestedLine(lines, lineNo) {
  const own = indentOf(lines[lineNo - 1]);
  let last = lineNo;
  for (let i = lineNo; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (/^#{1,6}\s/.test(lines[i]) || indentOf(lines[i]) <= own) break;
    last = i + 1;
  }
  return last;
}

// Changes a row's status, and stamps a CLOSED date if it has just entered a DONE type. A task
// that's done takes its unfinished subtasks with it: each one nested under it, at any depth,
// that isn't cancelled, ticked or already done or archived moves to the same status. They're
// changed from the bottom up, before the row itself, so every line number still holds.
function moveToStatus(markdown, lineNo, from, to, statuses, now) {
  const typeOf = (name) => (statuses.find((s) => s.name === name) || {}).type;
  const finishing = typeOf(to) === 'DONE' && typeOf(from) !== 'DONE';
  let text = markdown;
  if (finishing) {
    const last = lastNestedLine(stripComments(markdown), lineNo);
    const open = scanLines(markdown, createMatcher(statuses))
      .filter((i) => i.line > lineNo && i.line <= last && !i.cancelled && (i.status ? !['DONE', 'ARCHIVED'].includes(i.type) : i.mark === ' '))
      .sort((a, b) => b.line - a.line);
    for (const row of open) {
      text = moveToStatus(text, row.line, row.status, to, statuses, now);
      if (text === null) return null;
    }
  }
  const updated = replaceStatus(text, lineNo, from, to, statuses);
  if (updated === null) return null;
  return finishing ? setClosed(updated, lineNo, closedStamp(now)) : updated;
}

// Ticks or unticks a checkbox that has no status where it is. `allowed` is the set of lines
// where statuses count. There, ticking gives the row the DONE status, as a task's box does.
// Anywhere else only the box changes, so a tick box in notes never gains a keyword, and one
// with a stray status (shown as plain) still toggles. Returns null if the row has changed.
function toggleCheckbox(markdown, lineNo, text, checked, statuses, allowed, now) {
  const scope = { allowed: () => allowed };
  const item = scanLines(markdown, createMatcher(statuses, scope)).find((i) => i.line === lineNo);
  if (!item || item.status || item.mark === null || item.editText !== text) return null;
  const done = statuses.filter((s) => s.type === 'DONE');
  const doneName = (done.find((s) => s.name === 'DONE') || done[0] || {}).name;
  if (checked && !item.outside && doneName) return moveToStatus(markdown, lineNo, null, doneName, statuses, now);
  const mark = checked ? 'x' : ' ';
  return editLine(markdown, lineNo, (line) => line.slice(0, item.markAt) + mark + line.slice(item.markAt + 1));
}

// Sets, changes or (with null) removes the priority token on a status line. `priority` is A,
// B, C or a recurring R with its period, such as R|5D. Returns null if the line no longer has
// that status.
function setPriority(markdown, lineNo, status, priority, statuses) {
  const item = scanLines(markdown, createMatcher(statuses)).find((i) => i.line === lineNo);
  if (!item || !item.status || item.status !== status) return null;

  return editLine(markdown, lineNo, (text) => {
    if (item.priorityAt === -1) {
      if (!priority) return text;
      return text.slice(0, item.priorityInsert) + ' [#' + priority + ']' + text.slice(item.priorityInsert);
    }
    if (priority) return text.slice(0, item.priorityAt) + '[#' + priority + ']' + text.slice(item.priorityAt + item.priorityLength);
    const before = text.slice(0, item.priorityAt);
    const after = text.slice(item.priorityAt + item.priorityLength);
    if (!after.trim()) return before.trimEnd();
    return /^\s/.test(after) ? before + after.trimStart() : before.trimEnd() + after;
  });
}

const TIMEFRAME_FIELD = /^\s*\*\*\s*Active Timeframe\s*\*\*\s*:/i;
// Both "**Label**: value" and "**Label:** value" are used in the files.
const CREATED_FIELD = /^\s*\*\*\s*(?:Date\s+)?Created\s*(?:\*\*\s*:|:\s*\*\*)/i;
const PROJECT_TYPES = ['Milestone', 'Ongoing'];
const DATE_FIELDS = { reviewed: 'Date Reviewed', closed: 'Date Closed' };
const FLAG_FIELD = 'Flagged for Review';
const HEADER_FIELD_ORDER = ['Date Created', 'Date Reviewed', FLAG_FIELD, 'Date Closed', 'Active Timeframe', 'Project Dependency'];

// Finds a "**Label**: value" line. `at` is where the value starts.
// A file's header: its lines up to the first ## (or deeper) heading after the title, with
// the rest blanked so line numbers still hold. Sections have their own Date Reviewed and
// Flagged for Review lines, which mustn't be taken for the file's.
function headerLines(lines) {
  const title = titleIndex(lines);
  const end = lines.findIndex((line, i) => i > title && /^#{2,6}\s/.test(line));
  return end === -1 ? lines : lines.map((line, i) => (i >= end ? '' : line));
}

function findField(lines, label) {
  const pattern = new RegExp('^(\\s*\\*\\*\\s*' + label + '\\s*(?:\\*\\*\\s*:|:\\s*\\*\\*)\\s*)(.*)$', 'i');
  const idx = lines.findIndex((l) => pattern.test(l));
  if (idx === -1) return null;
  const m = lines[idx].match(pattern);
  return { line: idx + 1, at: m[1].length, value: m[2].trimEnd() };
}

// A project's leader. Before tentacles the field was called Owner, which isn't read any more:
// Compatibility lists it and renames it.
const LEADER_FIELD = 'Leader';
const OLD_LEADER_FIELD = 'Owner';
const findLeader = (lines) => findField(lines, LEADER_FIELD);

// Adds one or more new lines after line `lineNo`, or at the very top if lineNo is null.
function insertLine(markdown, lineNo, text) {
  const eol = (markdown.match(/\r\n?|\n/) || ['\n'])[0];
  const added = [].concat(text).join(eol);
  return editLine(markdown, lineNo || 1, (line) => (lineNo ? line + eol + added : added + eol + line));
}

// Finds the page title (and the tentacle keyword opening it), the Active Timeframe field and
// the Leader field. timeframe.anchor is the line a missing timeframe would be added after.
function parseHeader(markdown, tentacles) {
  const lines = headerLines(stripComments(markdown));
  const idx = titleIndex(lines);
  let title = null;
  if (idx !== -1) {
    const at = lines[idx].match(/^#\s+/)[0].length;
    const text = lines[idx].slice(at);
    const keyword = keywordRegex(tentacles.map((o) => o.id));
    const hit = keyword && text.match(keyword);
    const tail = hit ? text.slice(hit[0].length) : text;
    title = {
      line: idx + 1,
      at,
      tentacle: hit ? hit[1] : null,
      rest: tail.replace(/\s*#*\s*$/, '').trim(),
      restAt: lines[idx].length - tail.trimStart().length,
    };
  }
  const timeframe = lines.findIndex((l) => TIMEFRAME_FIELD.test(l));
  const created = lines.findIndex((l) => CREATED_FIELD.test(l));
  const anchor = created !== -1 ? created + 1 : title ? title.line : null;
  const value = timeframe === -1 ? '' : lines[timeframe].replace(/^[^:]*:/, '').trim();
  const dates = {};
  for (const [key, label] of Object.entries(DATE_FIELDS)) {
    const field = findField(lines, label);
    dates[key] = field ? { line: field.line, value: field.value } : { line: null, value: '' };
  }
  const dependency = findField(lines, 'Project Dependency');
  const type = findField(lines, 'Project Type');
  const flag = findField(lines, FLAG_FIELD);
  return {
    title,
    timeframe: { line: timeframe === -1 ? null : timeframe + 1, anchor, value, entries: timeframeEntries(value) },
    leader: findLeader(lines),
    createdLine: created === -1 ? null : created + 1,
    dates,
    dependency: dependency ? { line: dependency.line, value: dependency.value } : { line: null, value: '' },
    // Flagged for review whatever its Date Reviewed says, until it's next reviewed.
    flagged: Boolean(flag && /^yes$/i.test(flag.value.trim())),
    // `known` is the value as spelled in PROJECT_TYPES, or null if it isn't one of them.
    projectType: type && type.value.trim()
      ? { line: type.line, value: type.value.trim(), known: PROJECT_TYPES.find((t) => t.toLowerCase() === type.value.trim().toLowerCase()) || null }
      : null,
  };
}

const setDateField = (markdown, key, value) => setHeaderField(markdown, DATE_FIELDS[key], value);
const setDependency = (markdown, name) => setHeaderField(markdown, 'Project Dependency', name);

// Sets (or, with an empty value, clears) a header field. A missing field is added after
// the nearest earlier header field, or else after the title.
function setHeaderField(markdown, label, value) {
  const lines = headerLines(stripComments(markdown));
  const field = findField(lines, label);
  if (field) {
    return editLine(markdown, field.line, (text) => {
      const before = text.slice(0, field.at);
      const after = text.slice(field.at + field.value.length);
      if (!value) return before.trimEnd() + after;
      return before + (/\s$/.test(before) ? '' : ' ') + value + after;
    });
  }
  if (!value) return markdown;
  const earlier = HEADER_FIELD_ORDER.slice(0, HEADER_FIELD_ORDER.indexOf(label)).reverse();
  const anchor = earlier.map((l) => findField(lines, l)).find(Boolean);
  const title = titleIndex(lines);
  return insertLine(markdown, anchor ? anchor.line : title === -1 ? null : title + 1, `**${label}**: ${value}`);
}

// Adds "**Flagged for Review**: Yes" under Date Reviewed, or takes the line away.
function setReviewFlag(markdown, on) {
  const field = findField(headerLines(stripComments(markdown)), FLAG_FIELD);
  if (on) return setHeaderField(markdown, FLAG_FIELD, 'Yes');
  if (!field) return markdown;
  const bom = markdown.startsWith('﻿') ? '﻿' : '';
  const parts = markdown.slice(bom.length).split(/(\r\n?|\n)/); // text, ending, text, ending…
  parts.splice((field.line - 1) * 2, 2);
  return bom + parts.join('');
}

// Sets the value of the Leader field. Returns null if the field has changed.
function setLeader(markdown, lineNo, from, to) {
  const leader = findLeader(stripComments(markdown));
  if (!leader || leader.line !== lineNo || leader.value !== from) return null;
  return editLine(markdown, lineNo, (text) => {
    const before = text.slice(0, leader.at);
    return before + (/\s$/.test(before) ? '' : ' ') + to + text.slice(leader.at + from.length);
  });
}

// Sets the tentacle keyword in the page title. `from` is null if the title has none yet.
// Returns null if the title has changed.
function setTentacle(markdown, lineNo, from, to, tentacles) {
  const { title } = parseHeader(markdown, tentacles);
  if (!title || title.line !== lineNo || title.tentacle !== from) return null;
  return editLine(markdown, lineNo, (text) =>
    from
      ? text.slice(0, title.at) + to + text.slice(title.at + from.length)
      : text.slice(0, title.at) + to + ' ' + text.slice(title.at)
  );
}

// Regex source for a format made of YYYY, YY, MM and DD, and the tokens in capture order.
function dateSource(format) {
  const order = [];
  const source = format.replace(/YYYY|YY|MM|DD|[.*+?^${}()|[\]\\/]/g, (t) => {
    if (!/^[YMD]+$/.test(t)) return '\\' + t;
    order.push(t);
    return t.length === 4 ? '(\\d{4})' : '(\\d{2})';
  });
  return { source, order };
}

// Reads `text` as { Y, M, D }, or null if it doesn't match the format or isn't a real date.
function readDate(text, format) {
  const { source, order } = dateSource(format);
  const m = text.match(new RegExp('^' + source + '$'));
  if (!m) return null;
  const parts = {};
  order.forEach((token, i) => {
    parts[token[0]] = Number(m[i + 1]) + (token === 'YY' ? 2000 : 0);
  });
  if (!parts.Y || !parts.M || !parts.D) return null;
  const date = new Date(Date.UTC(parts.Y, parts.M - 1, parts.D));
  if (date.getUTCFullYear() !== parts.Y || date.getUTCMonth() !== parts.M - 1 || date.getUTCDate() !== parts.D) return null;
  return parts;
}

// A sortable number for a date, or null if it can't be read.
function parseDate(text, format) {
  const parts = readDate(text, format);
  return parts && parts.Y * 10000 + parts.M * 100 + parts.D;
}

function writeDate({ Y, M, D }, format) {
  const year = String(Y).padStart(4, '0');
  return format.replace('YYYY', year).replace('YY', year.slice(-2)).replace('MM', pad(M)).replace('DD', pad(D));
}

// Turns a date typed in the display format into the stored format, or null if unreadable.
function toStoredDate(text, displayFormat) {
  const parts = readDate(text, displayFormat);
  return parts && writeDate(parts, STORAGE_FORMAT);
}

// Returns an error message, or null if the timeframe is valid.
function timeframeError(start, end, format) {
  const from = parseDate(start, format);
  const to = parseDate(end, format);
  if (from === null || to === null) return `Dates must be real dates written as ${format}.`;
  return to < from ? "The end date can't be before the start date." : null;
}

// Returns an error message, or null if `value` is empty or a valid date.
function dateError(value, format) {
  return value && parseDate(value, format) === null ? `Enter a real date written as ${format}.` : null;
}

function formatDate(date, format) {
  return writeDate({ Y: date.getFullYear(), M: date.getMonth() + 1, D: date.getDate() }, format);
}

// Returns an error message, or null if `title` works as a file name on every system.
function projectTitleError(title, noun = 'title') {
  if (!title) return `Enter a ${noun}.`;
  if (title.length > 100) return `Keep the ${noun} to 100 characters or fewer.`;
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(title)) return `A ${noun} can't contain any of these characters: < > : " / \\ | ? *`;
  if (/\.$/.test(title)) return `A ${noun} can't end with a dot.`;
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(title)) return `That ${noun} is a reserved file name. Please choose another.`;
  return null;
}

// The starting content for a new tentacle's markdown file.
function newTentacleFile({ name, today }) {
  return `# ${name}\n**Date Created**: ${today}\n**Date Reviewed**:\n\n## Notes\n\n${NEW_TASK_LIST}`;
}

// The empty task list a new tentacle or Ongoing project file starts with.
const NEW_TASK_LIST = '## Tasks\n**Task List**: Yes\n';

// The folder name, file name and starting content for a new active project.
function newProjectFiles({ tentacleId, leaderTag, title, notes, today, projectType }) {
  const ongoing = projectType === 'Ongoing';
  const body = notes ? `\n${notes}\n` : '';
  return {
    folder: `+${tentacleId}_${title.replace(/\s+/g, '_')}`,
    file: `${title}.md`,
    content:
      `# ${tentacleId} ${title}\n` +
      `**Project Type:** ${projectType}\n` +
      `**Date Created**: ${today}\n` +
      '**Date Reviewed**:\n' +
      '**Date Closed**:\n' +
      (ongoing ? '' : '**Active Timeframe**:\n**Project Dependency**:\n') +
      `**${LEADER_FIELD}** : ${leaderTag}\n\n` +
      `## Notes\n${body}\n` +
      (ongoing ? NEW_TASK_LIST : '## Milestones\n'),
  };
}

// True if `format` contains a year, a month and a day that parseDate can read.
function isUsableDateFormat(format) {
  const sample = format.replace('YYYY', '2001').replace('YY', '01').replace('MM', '02').replace('DD', '03');
  return parseDate(sample, format) !== null;
}

// Splits an Active Timeframe value into month-accurate ranges. Entries that can't be read
// with `format` come back in `invalid`, so they can be reported rather than lost.
function parseTimeframes(value, format) {
  const toMonth = (n) => ({ year: Math.floor(n / 10000), month: Math.floor(n / 100) % 100 });
  const monthIndex = (d) => d.year * 12 + d.month - 1; // continuous, so ranges can cross years
  const ranges = [];
  const invalid = [];
  // Each range keeps its place among the entries, which is how an edit names it.
  for (const [index, raw] of timeframeEntries(value).entries()) {
    const { dates, milestones } = splitTimeframe(raw);
    const pair = dates.split(/\s+to\s+/i);
    const start = pair.length === 2 ? parseDate(pair[0], format) : null;
    const end = pair.length === 2 ? parseDate(pair[1], format) : null;
    if (start === null || end === null || end < start) invalid.push(raw);
    else ranges.push({ index, raw, dates, milestones, start: toMonth(start), end: toMonth(end), first: monthIndex(toMonth(start)), last: monthIndex(toMonth(end)) });
  }
  return { ranges, invalid };
}

// The ids from a tentacle's top-level ancestor down to the tentacle. Null if a parent is
// unknown or the parents form a loop.
function tentacleChain(tentacles, id) {
  const byId = new Map(tentacles.map((o) => [o.id, o]));
  const chain = [];
  for (let tentacle = byId.get(id); tentacle; tentacle = byId.get(tentacle.parent)) {
    if (chain.includes(tentacle.id)) return null;
    chain.unshift(tentacle.id);
    if (!tentacle.parent) return chain;
  }
  return null;
}

// Collapses runs of spaces, and trims the ends, as for a name typed into a form.
const cleanName = (text) => String(text).trim().replace(/\s+/g, ' ');

const csvField = (v) => (/[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);

// Returns Tentacles.csv text with one more row, following whatever column order the file has.
function appendTentacleCsv(csvText, tentacle) {
  const bom = csvText.startsWith('﻿') ? '﻿' : '';
  const body = csvText.slice(bom.length);
  const eol = (body.match(/\r\n?|\n/) || ['\r\n'])[0];
  const header = parseCsv(body)[0].map((h) => h.trim().toLowerCase());
  const row = header.map((column) => csvField(tentacle[column] || '')).join(',');
  return bom + body.replace(/[\r\n]+$/, '') + eol + row + eol;
}

// The Options.csv a new install starts with.
function newOptionsCsv({ dateFormat, roundup, projects }) {
  return ['Option,Value', `DATEFORMAT,"${dateFormat}"`, `ROUNDUP,${roundup}`, `PROJECTS,"${projects}"`, 'SHOWARCHIVED,"FALSE"'].join('\r\n') + '\r\n';
}

// The Status.csv a new install starts with: one status per type, with the ASSIGNED one named
// after the first person, or just ASSIGNED if their name can't be used as a status.
function newStatusCsv(person) {
  const name = person.trim().toUpperCase().replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/g, '');
  const assigned = name && !['TODO', 'WAITING', 'DONE', 'ARCHIVED'].includes(name) ? name : 'ASSIGNED';
  const rows = [
    ['Type', 'Name', 'Next'],
    ['UNASSIGNED', 'TODO', assigned],
    ['ASSIGNED', assigned, 'DONE'],
    ['WAITING', 'WAITING', 'DONE'],
    ['DONE', 'DONE', 'ARCHIVED'],
    ['ARCHIVED', 'ARCHIVED', ''],
  ];
  return rows.map((row) => row.map(csvField).join(',')).join('\r\n') + '\r\n';
}

// Options.csv without the row for `key`, keeping every other line as it is.
function removeOptionRow(csvText, key) {
  const lines = csvText.split(/(?<=\n)/);
  return lines.filter((line) => line.split(',')[0].replace(/^﻿/, '').replace(/"/g, '').trim().toUpperCase() !== key).join('');
}

// Returns Options.csv text with new values for the given keys. Everything else is kept,
// including the line endings and the quoted Value column.
function updateOptionsCsv(csvText, values) {
  const bom = csvText.startsWith('﻿') ? '﻿' : '';
  const body = csvText.slice(bom.length);
  const eol = (body.match(/\r\n?|\n/) || ['\r\n'])[0];
  const rows = parseCsv(body);
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const keyCol = header.indexOf('option');
  const valueCol = header.indexOf('value');
  const quoted = (v) => '"' + v.replace(/"/g, '""') + '"';
  const present = new Set();
  const lines = rows.map((row, i) => {
    if (i === 0) return row.map(csvField).join(',');
    const key = (row[keyCol] || '').trim();
    present.add(key);
    const next = row.slice();
    if (Object.prototype.hasOwnProperty.call(values, key)) next[valueCol] = values[key];
    return next.map((v, col) => (col === valueCol ? quoted(v) : csvField(v))).join(',');
  });
  // An option the file doesn't have yet, such as SHOWARCHIVED in an older file, is added.
  for (const [key, value] of Object.entries(values)) {
    if (present.has(key)) continue;
    const row = header.map(() => '');
    row[keyCol] = key;
    row[valueCol] = value;
    lines.push(row.map((v, col) => (col === valueCol ? quoted(v) : csvField(v))).join(','));
  }
  return bom + lines.join(eol) + (/[\r\n]$/.test(body) ? eol : '');
}

// Appends "start to end" to the Active Timeframe field, adding the field if it's missing.
// `milestones`, if given, limits it to those milestones.
function addTimeframe(markdown, start, end, milestones) {
  const entry = timeframeText(`${start} to ${end}`, milestones);
  const { timeframe } = parseHeader(markdown, []);
  if (timeframe.line) {
    return editLine(markdown, timeframe.line, (text) => {
      const hasValue = text.replace(/^[^:]*:/, '').trim() !== '';
      return text.trimEnd() + (hasValue ? ', ' : ' ') + entry;
    });
  }
  return insertLine(markdown, timeframe.anchor, `**Active Timeframe**: ${entry}`);
}

// Replaces the timeframe at `index` with "start to end", or removes it if `entry` is null.
// Returns null if that timeframe is no longer what the page showed.
function editTimeframe(markdown, index, from, entry) {
  const { entries } = parseHeader(markdown, []).timeframe;
  if (entries[index] !== from) return null;
  entries.splice(index, 1, ...(entry ? [entry] : []));
  return setHeaderField(markdown, 'Active Timeframe', entries.join(', '));
}

const STALE_ROW = 'That row has changed in the file, so nothing was updated.';

// Runs `change(rows, columns)` over a CSV's data rows, where `columns` gives the position
// of each named column (added if missing). `change` edits rows in place and returns an
// error message, or nothing if all went well. Other rows and columns are kept.
function editCsv(csvText, names, change) {
  const bom = csvText.startsWith('﻿') ? '﻿' : '';
  const body = csvText.slice(bom.length);
  const eol = (body.match(/\r\n?|\n/) || ['\r\n'])[0];
  const parsed = parseCsv(body);
  const head = parsed[0].slice();
  const columns = {};
  for (const name of names) {
    const at = head.findIndex((h) => h.trim().toLowerCase() === name);
    columns[name] = at === -1 ? head.push(name[0].toUpperCase() + name.slice(1)) - 1 : at;
  }
  const rows = parsed.slice(1).filter((row) => row.some((cell) => cell.trim())).map((row) => head.map((_, i) => row[i] || '').concat(row.slice(head.length)));
  const error = change(rows, columns);
  if (error) return { error };
  return { text: bom + [head, ...rows].map((row) => row.map(csvField).join(',')).join(eol) + eol };
}

// Adds, changes or deletes a row of Status.csv. `from` is the name of the row to change.
// Renaming or deleting a status also updates any other status's Next that points to it.
function editStatusCsv(csvText, { action, from, type, name, next }) {
  return editCsv(csvText, ['type', 'name', 'next'], (rows, col) => {
    const at = action === 'add' ? -1 : rows.findIndex((row) => row[col.name].trim() === from);
    if (action !== 'add' && at === -1) return STALE_ROW;
    const pointAt = (to) => rows.forEach((row) => {
      if (row[col.next].trim() === from) row[col.next] = to;
    });
    if (action === 'delete') {
      rows.splice(at, 1);
      return pointAt('');
    }
    const clean = name.trim().toUpperCase();
    if (!clean) return 'Enter a name.';
    if (!/^[\p{L}\p{N}_-]+$/u.test(clean)) return 'A status name can only use letters, numbers, hyphens and underscores.';
    if (!STATUS_TYPES.includes(type)) return 'Choose a status type.';
    if (rows.some((row, i) => i !== at && row[col.name].trim() === clean)) return `There is already a status called ${clean}.`;

    const defined = rows
      .filter((_, i) => i !== at)
      .map((row) => ({ type: row[col.type].trim(), name: row[col.name].trim() }))
      .filter((s) => STATUS_TYPES.includes(s.type) && s.name)
      .concat({ type, name: clean });
    const target = next === from ? clean : next;
    if (target && !withDefaultStatuses(defined).some((s) => s.name === target)) return `"${target}" isn't a status.`;

    if (action === 'add') {
      const row = rows.length ? rows[0].map(() => '') : Object.values(col).map(() => '');
      rows.push(row);
    } else {
      pointAt(clean);
    }
    const row = rows[action === 'add' ? rows.length - 1 : at];
    row[col.type] = type;
    row[col.name] = clean;
    row[col.next] = target;
    return null;
  });
}

// A leader's tag: a hash, then their name without any punctuation.
function leaderTag(name) {
  const bare = name.replace(/[\p{P}\p{S}]/gu, '').replace(/\s+/g, ' ').trim();
  return bare ? `#${bare}` : '';
}

// Adds, changes or deletes a row of Leaders.csv. `from` is the tag of the row to change.
// Changes one row of Colours.csv. Its rows are fixed, as each is used by the stylesheet.
function editColourCsv(csvText, { from, colour }) {
  return editCsv(csvText, ['name', 'colour'], (rows, col) => {
    const row = rows.find((r) => r[col.name].trim() === from);
    if (!row) return STALE_ROW;
    const clean = normaliseHex(colour);
    if (!clean) return 'Enter a 6 character hex value, such as #a6e3c0.';
    row[col.colour] = clean;
    return null;
  });
}

function editLeaderCsv(csvText, { action, from, name }) {
  return editCsv(csvText, ['tag', 'name'], (rows, col) => {
    const at = action === 'add' ? -1 : rows.findIndex((row) => row[col.tag].trim() === from);
    if (action !== 'add' && at === -1) return STALE_ROW;
    if (action === 'delete') {
      rows.splice(at, 1);
      return null;
    }
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!clean) return 'Enter a name.';
    const tag = leaderTag(clean);
    if (!tag) return 'A name needs at least one letter or number.';
    if (rows.some((row, i) => i !== at && row[col.tag].trim() === tag)) return `There is already a leader with the tag ${tag}.`;
    if (action === 'add') rows.push(rows.length ? rows[0].map(() => '') : Object.values(col).map(() => ''));
    const row = rows[action === 'add' ? rows.length - 1 : at];
    row[col.tag] = tag;
    row[col.name] = clean;
    return null;
  });
}

// Adds, changes or deletes a row of entities.csv. `from` is the Directory of the row
// to change. `dirError` says why a Directory can't be used, or null. The last row can't be
// deleted, as the dashboard would fall back to the main folder, which holds no entity's data.
function editEntityCsv(csvText, { action, from, name, dir }, dirError) {
  return editCsv(csvText, ['name', 'directory'], (rows, col) => {
    const at = action === 'add' ? -1 : rows.findIndex((row) => row[col.directory].trim() === from);
    if (action !== 'add' && at === -1) return STALE_ROW;
    if (action === 'delete') {
      if (rows.length === 1) return 'Keep at least one entity.';
      rows.splice(at, 1);
      return null;
    }
    const clean = cleanName(name);
    const cleanDir = dir.trim();
    if (!clean) return 'Enter a name.';
    const error = dirError(cleanDir);
    if (error) return error;
    if (rows.some((row, i) => i !== at && row[col.directory].trim().toLowerCase() === cleanDir.toLowerCase())) return `Another entity already uses the folder "${cleanDir}".`;
    if (action === 'add') rows.push(rows.length ? rows[0].map(() => '') : Object.values(col).map(() => ''));
    const row = rows[action === 'add' ? rows.length - 1 : at];
    row[col.name] = clean;
    row[col.directory] = cleanDir;
    return null;
  });
}

// ---------- review agenda (_Time_Management/AgendaItems.csv) ----------

const AGENDA_TYPES = ['text', 'rule'];
// The REVIEW_ALL groups that aren't project directories. They win over a directory of the same name.
const AGENDA_GROUPS = ['TopTentacles', 'Tentacles', 'Active', 'Inactive', 'Scheduled', 'Deadlines', 'Bookings', 'Incubator', 'Catalogs'];
// Entities, the top-level tentacles, was renamed when entities became the folders in entities.csv.
const OLD_AGENDA_GROUPS = { entities: 'TopTentacles' };

// The agenda's rows as { type, item, checked }. Blank rows are skipped, as editCsv drops them,
// so a row's place in this list is the index used to edit it.
function parseAgenda(csvText) {
  const rows = parseCsv(csvText);
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const cell = (row, name) => (row[header.indexOf(name)] || '').trim();
  return rows
    .slice(1)
    .filter((row) => row.some((c) => c.trim()))
    .map((row) => ({ type: cell(row, 'type').toLowerCase(), item: cell(row, 'item'), checked: cell(row, 'checked').toLowerCase() === 'true' }));
}

// A rule item: [[REVIEW|ID]], [[REVIEW|ID#Project Title]] or [[REVIEW_ALL|Group]] (with
// Tentacles#ID for one tentacle's tentacles). Returns null if it isn't one of those.
function parseAgendaRule(item) {
  const m = item.trim().match(/^\[\[\s*(REVIEW_ALL|REVIEW)\s*\|([^#\]]*)(?:#([^\]]*))?\]\]$/i);
  if (!m) return null;
  const name = m[2].trim();
  const after = (m[3] || '').trim();
  if (!name) return null;
  if (m[1].toUpperCase() === 'REVIEW') return { kind: 'review', tentacle: name, project: after };
  const known = OLD_AGENDA_GROUPS[name.toLowerCase()] || name;
  const group = AGENDA_GROUPS.find((g) => g.toLowerCase() === known.toLowerCase()) || name;
  return { kind: 'all', group, tentacle: after };
}

// Adds, changes or deletes a row of AgendaItems.csv. Items can repeat, so a row is found by
// its `index` and only changed if its Item is still `fromItem`.
function editAgendaCsv(csvText, { action, index, fromItem, type, item, checked }) {
  return editCsv(csvText, ['type', 'item', 'checked'], (rows, col) => {
    const at = action === 'add' ? -1 : index;
    if (action !== 'add' && (!rows[at] || rows[at][col.item].trim() !== fromItem)) return STALE_ROW;
    if (action === 'delete') {
      rows.splice(at, 1);
      return null;
    }
    const cleanType = type.trim().toLowerCase();
    const cleanItem = item.trim();
    if (!AGENDA_TYPES.includes(cleanType)) return 'Choose text or rule.';
    if (!cleanItem) return 'Enter an item.';
    if (cleanType === 'rule' && !parseAgendaRule(cleanItem)) return 'A rule is written [[REVIEW|ID]], [[REVIEW|ID#Project Title]] or [[REVIEW_ALL|Group]].';
    if (action === 'add') rows.push(rows.length ? rows[0].map(() => '') : Object.values(col).map(() => ''));
    const row = rows[action === 'add' ? rows.length - 1 : at];
    row[col.type] = cleanType;
    row[col.item] = cleanItem;
    // The Options page leaves Checked alone, and a new row starts unticked.
    if (checked !== undefined) row[col.checked] = String(checked).trim().toLowerCase() === 'true' ? 'true' : 'false';
    else if (action === 'add') row[col.checked] = 'false';
    return null;
  });
}

// Every <template name="..."> in a component file, as { name: source }. Line breaks and
// the indentation after them are only for reading, so they're dropped.
function parseComponents(html) {
  const components = {};
  for (const [, name, body] of html.matchAll(/<template name="([\w-]+)">([\s\S]*?)<\/template>/g)) {
    components[name] = body.replace(/\r?\n[ \t]*/g, '');
  }
  return components;
}

module.exports = {
  LEADER_FIELD,
  OLD_LEADER_FIELD,
  headerLines,
  STATUS_TYPES,
  editStatusCsv,
  editLeaderCsv,
  editEntityCsv,
  AGENDA_GROUPS,
  parseAgenda,
  parseAgendaRule,
  editAgendaCsv,
  PRIORITIES,
  RECUR_VALUE,
  addPeriod,
  PLANNING_LINE,
  withDefaultStatuses,
  moveToStatus,
  titleIndex,
  setPlanningDate,
  timeframeEntries,
  splitTimeframe,
  timeframeText,
  dependencyEntries,
  dependencyText,
  findField,
  setHeaderField,
  editLine,
  insertLine,
  parseCsv,
  csvField,
  cleanName,
  parseStatuses,
  parseTentacles,
  parseLeaders,
  mentionPattern,
  findMentions,
  parseColours,
  themeStylesheet,
  renameColourRows,
  parseComponents,
  editColourCsv,
  parseOptions,
  parseHeader,
  setTentacle,
  setLeader,
  setDateField,
  setReviewFlag,
  setDependency,
  dateError,
  formatDate,
  toStoredDate,
  STORAGE_FORMAT,
  projectTitleError,
  newProjectFiles,
  newOptionsCsv,
  removeOptionRow,
  newStatusCsv,
  leaderTag,
  PROJECT_TYPES,
  newTentacleFile,
  appendTentacleCsv,
  timeframeError,
  addTimeframe,
  editTimeframe,
  isUsableDateFormat,
  parseTimeframes,
  tentacleChain,
  updateOptionsCsv,
  withAdvance,
  stripComments,
  createMatcher,
  taskBlockLines,
  CHECKBOX_ROW,
  scanLines,
  findTodos,
  replaceStatus,
  toggleCheckbox,
  setPriority,
};
