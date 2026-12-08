// Helpers shared by every page: folder names, dates, HTML components and server requests.
// Folder names:
//   +TENTACLE_Project_Title          -> active
//   -TENTACLE_Project_Title          -> inactive
//   YYYY-MM-DD_TENTACLE_Project_Title -> archived (separator may be '-', '.' or '_')
// The status recorded in the directory's _Projects.csv, which the server sends, comes before + or -.
(function (global) {
  'use strict';
  const { splitTimeframe } = global.PMS.rules;

  const ARCHIVE_RE = /^(\d{4})[.\-_](\d{2})[.\-_](\d{2})[_\s-]*/;

  // Inside the Review page's overlay, a page shows without its menu and sidebar.
  if (global.self !== global.top) document.documentElement.classList.add('embedded');

  function parseFolder(folder, recorded) {
    let status = 'unknown';
    let archivedOn = null;
    // Outside the first project directory a folder is named "directory/folder".
    const name = folder.slice(folder.lastIndexOf('/') + 1);
    let rest = name;

    if (rest.startsWith('+')) {
      status = 'active';
      rest = rest.slice(1);
    } else if (rest.startsWith('-')) {
      status = 'inactive';
      rest = rest.slice(1);
    } else {
      const m = rest.match(ARCHIVE_RE);
      if (m) {
        status = 'archived';
        archivedOn = `${m[1]}-${m[2]}-${m[3]}`;
        rest = rest.slice(m[0].length);
      }
    }

    if (recorded && status !== 'archived') status = recorded;

    const parts = rest.split('_').filter(Boolean);
    const tentacle = parts.length > 1 ? parts[0] : '';
    const title = (parts.length > 1 ? parts.slice(1) : parts).join(' ') || name;

    return { folder, status, archivedOn, tentacle, title };
  }

  const STATUS_LABELS = {
    active: 'Active',
    inactive: 'Inactive',
    archived: 'Archived',
    unknown: 'Unsorted',
  };

  // A suggested ID for a new tentacle, in the style of the others.
  const suggestTentacleId = (name) => name.toUpperCase().replace(/[^A-Z0-9]+/g, '');

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ---------- components ----------

  // All markup lives in public/components/*.html, delivered by api/components.js.
  // {{slot}} is escaped, {{{slot}}} is HTML that's already safe, and
  // {{#if slot}}...{{else}}...{{/if}} is optional markup.
  const SLOT = /(\{\{\{\w+\}\}\}|\{\{(?:#if \w+|else|\/if|\w+)\}\})/;
  const parsedComponents = new Map();

  function parseComponent(source) {
    const tokens = source.split(SLOT);
    let at = 0;
    function block() {
      const nodes = [];
      while (at < tokens.length && tokens[at] !== '{{else}}' && tokens[at] !== '{{/if}}') {
        const token = tokens[at++];
        const condition = token.match(/^\{\{#if (\w+)\}\}$/);
        if (condition) {
          const yes = block();
          let no = [];
          if (tokens[at] === '{{else}}') {
            at++;
            no = block();
          }
          at++; // the closing {{/if}}
          nodes.push({ test: condition[1], yes, no });
        } else if (/^\{\{\{\w+\}\}\}$/.test(token)) {
          nodes.push({ raw: token.slice(3, -3) });
        } else if (/^\{\{\w+\}\}$/.test(token)) {
          nodes.push({ text: token.slice(2, -2) });
        } else if (token) {
          nodes.push(token);
        }
      }
      return nodes;
    }
    return block();
  }

  function fillComponent(nodes, data) {
    return nodes
      .map((node) => {
        if (typeof node === 'string') return node;
        if (node.test) return fillComponent(data[node.test] ? node.yes : node.no, data);
        const value = data[node.raw || node.text];
        if (value === undefined || value === null) return '';
        return node.raw ? String(value) : escapeHtml(value);
      })
      .join('');
  }

  // The HTML of a named component, with its slots filled in.
  function component(name, data) {
    if (!parsedComponents.has(name)) {
      const source = (global.PMS_COMPONENTS || {})[name];
      if (source === undefined) throw new Error('No component called ' + name);
      parsedComponents.set(name, parseComponent(source));
    }
    return fillComponent(parsedComponents.get(name), data || {});
  }

  // The same, as a live element, for a component with a single root such as a dialog.
  function element(name, data) {
    const holder = document.createElement('template');
    holder.innerHTML = component(name, data);
    return holder.content.firstElementChild;
  }

  // ---------- back to top ----------

  // A small button on every page that appears once it's scrolled down a little.
  const SHOW_BACK_TO_TOP = 200; // pixels scrolled
  document.addEventListener('DOMContentLoaded', () => {
    const button = element('back-to-top');
    // In the page grid it can sit just left of the Todos sidebar, whatever its width.
    (document.querySelector('.shell') || document.body).appendChild(button);
    const update = () => {
      button.hidden = global.scrollY < SHOW_BACK_TO_TOP;
    };
    global.addEventListener('scroll', update, { passive: true });
    button.addEventListener('click', () => {
      const still = global.matchMedia('(prefers-reduced-motion: reduce)').matches;
      global.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' });
    });
    update();
  });

  // ---------- server requests ----------

  const UNREACHABLE = 'Could not reach the dashboard server.';

  // The parsed reply, or an error if the server refused.
  function getJson(url) {
    return fetch(url).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  // For replies whose body explains a failure: resolves to { ok, data } either way.
  function readJson(url) {
    return fetch(url).then((r) => r.json().then((data) => ({ ok: r.ok, data })));
  }

  // Resolves to { ok, error, body }. Rejects only if the server can't be reached.
  async function postJson(url, fields) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, error: body.error, body };
  }

  // ---------- page helpers ----------

  function loadError(what, err) {
    return component('error-card', { message: 'Could not load ' + what + ' (' + err.message + ').' });
  }

  function showFormError(el, message) {
    el.textContent = message;
    el.hidden = false;
  }

  // A saved array from localStorage, or an empty one.
  function storedList(key) {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      return Array.isArray(saved) ? saved : [];
    } catch (_) {
      return [];
    }
  }

  // For comparing headings typed by hand.
  const normalText = (text) => text.trim().replace(/\s+/g, ' ').toLowerCase();

  // The heading named after the # in the address.
  function hashReference() {
    const reference = location.hash.slice(1);
    try {
      return decodeURIComponent(reference);
    } catch (_) {
      return reference; // not encoded: use it as it is
    }
  }

  function setViewInAddress(view, defaultView) {
    const query = new URLSearchParams(location.search);
    if (view === defaultView) query.delete('view');
    else query.set('view', view);
    history.replaceState(null, '', '?' + query.toString() + location.hash);
  }

  function clearSelection() {
    const selection = window.getSelection && window.getSelection();
    if (selection) selection.removeAllRanges(); // a double-click selects a word
  }

  const tentacleHref = (root, id) => 'tentacle.html?id=' + encodeURIComponent(root) + (id === root ? '' : '&tab=' + encodeURIComponent(id));

  // A YYYY-MM-DD date as a whole number of days, so two can be subtracted.
  const dayNumber = (date) => {
    const [y, m, d] = date.split('-').map(Number);
    return Date.UTC(y, m - 1, d) / 86400000;
  };

  const byFolderTitle = (a, b) => parseFolder(a.folder).title.localeCompare(parseFolder(b.folder).title);

  // Fills in an ID from the name, until the ID has been typed into by hand.
  function suggestIdFrom(nameField, idField) {
    let edited = false;
    nameField.addEventListener('input', () => {
      if (!edited) idField.value = suggestTentacleId(nameField.value);
    });
    idField.addEventListener('input', () => {
      edited = true;
    });
  }

  function openDialog(dialog) {
    dialog.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove());
    document.body.appendChild(dialog);
    dialog.showModal();
  }

  // A popup with some fields. `send(form)` resolves to { ok, error }, and `done` runs on success.
  function formDialog({ heading, fields, submit, failure, send, done }) {
    const dialog = element('form-dialog', { heading, fields, submit });
    const form = dialog.querySelector('form');
    const error = dialog.querySelector('.form-error');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.hidden = true;
      try {
        const result = await send(form);
        if (result.ok) await done(result, dialog);
        else showFormError(error, result.error || failure);
      } catch (_) {
        showFormError(error, UNREACHABLE);
      }
    });
    openDialog(dialog);
    return form;
  }

  // Replaces `host` with a field and Save and Cancel buttons. `prepare` sets up a field that
  // needs it, and that places its own cursor.
  function inlineEditor({ host, field: fieldHtml, prepare, value, unchanged, send, onSaved, onCancel, submitsOn }) {
    const editor = element('inline-editor', { field: fieldHtml });
    const field = editor.querySelector('.inline-field');
    const error = editor.querySelector('.form-error');
    if (prepare) prepare(field);
    field.value = value;
    host.innerHTML = '';
    host.appendChild(editor);
    field.focus({ preventScroll: Boolean(prepare) });

    let saving = false;
    const submit = async () => {
      if (saving) return;
      if (unchanged(field)) return onCancel();
      saving = true;
      error.hidden = true;
      try {
        const result = await send(field);
        if (result.ok) await onSaved();
        else showFormError(error, result.error || 'Could not save that.');
      } catch (_) {
        showFormError(error, UNREACHABLE);
      } finally {
        saving = false;
      }
    };
    editor.querySelector('[data-save]').addEventListener('click', submit);
    editor.querySelector('[data-cancel]').addEventListener('click', onCancel);
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') onCancel();
      else if (e.key === 'Enter' && submitsOn(e)) {
        e.preventDefault();
        submit();
      }
    });
    return field;
  }

  // ---------- dependencies ----------

  // A Timeline row is a project's folder, or "archive:Title" for an entry in _Archive.md.
  const ARCHIVE_TOKEN = 'archive:';
  const dependencyTitle = (token) => (token.startsWith(ARCHIVE_TOKEN) ? token.slice(ARCHIVE_TOKEN.length) : parseFolder(token).title);
  const dependencyHref = (token) =>
    token.startsWith(ARCHIVE_TOKEN) ? 'archive.html#' + encodeURIComponent(token.slice(ARCHIVE_TOKEN.length)) : 'project.html?folder=' + encodeURIComponent(token);

  // A Project Dependency list as read, [{ name, milestones, target }]: each a link where it
  // names something, with its milestones after it in brackets.
  const dependencyLinks = (list) =>
    list
      .map((d) =>
        component('dependency-item', {
          name: d.target ? component('link', { href: dependencyHref(d.target), label: d.name }) : escapeHtml(d.name),
          milestones: d.milestones ? d.milestones.join('; ') : '',
        })
      )
      .join(', ');

  // The dependency picker in a form: a row per dependency, each a project and tick boxes of its
  // milestones, where none ticked means the whole project. `choices` are { id, name,
  // milestones }, and `current` the list as written, [{ name, milestones }]. A current name
  // that's no longer a choice is still listed, so it isn't dropped without being seen.
  const milestoneKey = (name) => String(name).trim().replace(/\s+/g, ' ').toLowerCase();
  function dependencyPicker(form, choices, current) {
    const holder = form.querySelector('[data-dependency-picker]');
    const rows = holder.querySelector('.dependency-rows');
    const list = choices.concat(current.filter((d) => !choices.some((c) => c.id === d.name)).map((d) => ({ id: d.name, name: d.name + ' (not found)', milestones: [] })));
    const drawMilestones = (row, ticked) => {
      const choice = list.find((c) => c.id === row.querySelector('select').value);
      const titles = choice ? choice.milestones : [];
      const boxes = titles.map((title) => component('dependency-milestone', { title, checked: (ticked || []).some((m) => milestoneKey(m) === milestoneKey(title)) }));
      row.querySelector('.dependency-milestones').innerHTML = boxes.length ? component('dependency-milestones', { boxes: boxes.join('') }) : '';
    };
    const addRow = ({ name, milestones }) => {
      const options = [component('option', { value: '', label: 'Choose a project…', selected: !name })]
        .concat(list.map((c) => component('option', { value: c.id, label: c.name, selected: c.id === name })))
        .join('');
      const row = rows.appendChild(element('dependency-row', { options }));
      drawMilestones(row, milestones);
    };
    (current.length ? current : [{ name: '', milestones: null }]).forEach(addRow);
    holder.addEventListener('change', (e) => {
      const select = e.target.closest('.dependency-row select');
      if (select) drawMilestones(select.closest('.dependency-row'), null);
    });
    holder.addEventListener('click', (e) => {
      if (e.target.closest('[data-dependency-add]')) addRow({ name: '', milestones: null });
      const remove = e.target.closest('[data-dependency-remove]');
      if (remove) remove.closest('.dependency-row').remove();
    });
  }

  // The picker's list, [{ name, milestones }], leaving out rows with no project chosen.
  const readDependencyPicker = (form) =>
    Array.from(form.querySelectorAll('.dependency-row'))
      .map((row) => ({ name: row.querySelector('select').value, milestones: Array.from(row.querySelectorAll('.dependency-milestones input:checked')).map((box) => box.value) }))
      .filter((d) => d.name)
      .map((d) => ({ name: d.name, milestones: d.milestones.length ? d.milestones : null }));

  // ---------- milestones and project rows ----------

  // What each milestone colour means.
  const STATE_LABELS = { done: 'Complete', partial: 'In progress', todo: 'Not started', none: 'Unplanned' };

  // One coloured segment per milestone, like the bar on a project's Overview tab.
  function progressBar(milestones) {
    if (!milestones.length) return component('progress-empty');
    const done = milestones.filter((m) => m.state === 'done').length;
    const segments = milestones.map((m) => component('progress-segment', { state: m.state, title: m.title + ': ' + STATE_LABELS[m.state] }));
    return component('progress-bar', { done, total: milestones.length, segments: segments.join('') });
  }

  const legendItems = () => Object.keys(STATE_LABELS).map((state) => component('legend-state', { state, label: STATE_LABELS[state] })).join('');

  function progressLegend() {
    return component('legend', { items: legendItems() });
  }

  function statusLabel(project) {
    return STATUS_LABELS[project.status] + (project.archivedOn ? ' · ' + displayDate(project.archivedOn) : '');
  }

  // One row of a project list. `timeframes` and `tentacleShown` are optional extras.
  function projectRow(project, { label, timeframes, tentacleShown, progress }) {
    return component('project-row', {
      folder: encodeURIComponent(project.folder),
      pill: component('pill', { status: project.status, label }),
      title: project.title,
      tentacle: tentacleShown ? project.tentacle : '',
      dates: (timeframes || []).map((t) => component('project-row-date', { date: displayDates(t) })).join(''),
      progress,
    });
  }

  // Dates are stored as YYYY-MM-DD. DATEFORMAT only changes how they're shown.
  let dateFormat = 'YYYY-MM-DD';

  function setDateFormat(format) {
    if (format) dateFormat = format;
  }

  function displayDate(stored) {
    const m = stored.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return stored;
    const real = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (real.getUTCMonth() !== Number(m[2]) - 1 || real.getUTCDate() !== Number(m[3])) return stored;
    return dateFormat.replace('YYYY', m[1]).replace('YY', m[1].slice(2)).replace('MM', m[2]).replace('DD', m[3]);
  }

  // Shows every stored date within a piece of text in the display format.
  function displayDates(text) {
    return text.replace(/(?<![0-9])(?<![0-9][-./_])\d{4}-\d{2}-\d{2}(?![0-9])(?![-./_][0-9])/g, displayDate);
  }

  // A date typed in the display format (or as YYYY-MM-DD) as YYYY-MM-DD, or '' if it isn't one.
  // Only used to open the calendar on the typed date: the server checks what's saved.
  function storedDateOf(text) {
    const typed = String(text || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(typed)) return typed;
    const order = [];
    const pattern = dateFormat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/YYYY|YY|MM|DD/g, (token) => {
      order.push(token);
      return token === 'YYYY' ? '(\\d{4})' : '(\\d{1,2})';
    });
    const m = typed.match(new RegExp('^' + pattern + '$'));
    if (!m) return '';
    const part = (token) => m[order.indexOf(token) + 1];
    const year = part('YYYY') || (part('YY') ? '20' + part('YY').padStart(2, '0') : '');
    return year && part('MM') && part('DD') ? [year, part('MM').padStart(2, '0'), part('DD').padStart(2, '0')].join('-') : '';
  }

  // Any field (its HTML) with the calendar button every date field has, as status.js handles.
  const dateField = (field, stored = '') => component('date-field', { field, stored });

  // The fixed status types, in order. Status names always come from _Options/Status.csv.
  const TYPES = ['UNASSIGNED', 'ASSIGNED', 'WAITING', 'DONE', 'ARCHIVED'];

  function presentTypes(statuses) {
    return TYPES.filter((t) => statuses.some((s) => s.type === t));
  }

  function badgeClass(type) {
    return 'badge type-' + TYPES.indexOf(type);
  }

  // The entities from entities.csv as a dropdown. With only one there's nothing to
  // choose. It's on every page with the menu, and on setup and login, which have none.
  function entityPicker() {
    const entities = global.PMS_ENTITIES || [];
    if (entities.length < 2) return '';
    const options = entities.map((e) => component('option', { value: e.dir, label: e.name, selected: e.dir === global.PMS_ENTITY })).join('');
    return component('entity-select', { options });
  }

  // Pages about one project, tentacle or catalog may not exist in the other entity, so they
  // go to the Dashboard. Other pages reload as they are, keeping only the query of pages
  // whose query names a kind of page rather than one item.
  const SINGLE_ITEM_PAGES = ['project.html', 'tentacle.html', 'catalog.html'];
  const KEEP_QUERY_PAGES = ['networking.html', 'compatibility.html', 'options.html'];
  document.addEventListener('change', async (e) => {
    const select = e.target.closest('[data-entity-select]');
    if (!select) return;
    try {
      await postJson('api/entity-select', { dir: select.value });
    } catch (_) {
      /* the reload below shows whichever entity the server has */
    }
    const page = location.pathname.split('/').pop();
    if (SINGLE_ITEM_PAGES.includes(page)) location.assign('./');
    else location.assign((page || './') + (KEEP_QUERY_PAGES.includes(page) ? location.search : ''));
  });

  global.PMS = Object.assign(global.PMS || {}, {
    entityPicker,
    parseFolder,
    STATUS_LABELS,
    STATE_LABELS,
    progressBar,
    progressLegend,
    legendItems,
    dependencyTitle,
    dependencyHref,
    dependencyLinks,
    dependencyPicker,
    readDependencyPicker,
    statusLabel,
    projectRow,
    escapeHtml,
    suggestTentacleId,
    presentTypes,
    badgeClass,
    setDateFormat,
    displayDate,
    displayDates,
    storedDateOf,
    dateField,
    component,
    element,
    UNREACHABLE,
    getJson,
    readJson,
    postJson,
    loadError,
    showFormError,
    storedList,
    normalText,
    hashReference,
    setViewInAddress,
    clearSelection,
    tentacleHref,
    splitTimeframe,
    byFolderTitle,
    dayNumber,
    suggestIdFrom,
    openDialog,
    formDialog,
    inlineEditor,
  });
})(window);
