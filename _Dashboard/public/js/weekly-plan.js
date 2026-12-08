// Plan: pick unassigned milestone items into a Focus list, alongside everything already assigned, then log it.
(function () {
  'use strict';
  const { parseFolder, displayDates, setDateFormat, badgeClass, markdown: md, status, component, getJson, postJson, loadError, showFormError, storedList, UNREACHABLE } = window.PMS;

  const contentEl = document.getElementById('content');
  const STORAGE_KEY = 'pms.weeklyFocus.' + (window.PMS_ENTITY || ''); // each entity has its own picks
  const COLLAPSED_KEY = 'pms.planCollapsed';

  let projects = [];
  let available = []; // the rows shown in the upper lists, indexed by data-focus-add
  let focus = storedList(STORAGE_KEY); // the picked rows: { folder, file, milestone, text }, in the order they were picked
  const collapsed = new Set(storedList(COLLAPSED_KEY)); // the keys of the closed boxes

  function remember(key, list) {
    try {
      localStorage.setItem(key, JSON.stringify(list));
    } catch (_) {
      /* storage unavailable: it just won't survive a page reload */
    }
  }

  const saveFocus = () => remember(STORAGE_KEY, focus);

  // Rows are matched by text, as a status change can shift line numbers in the file.
  const sameRow = (entry, row) =>
    entry.folder === row.folder && entry.file === row.file && entry.milestone === row.milestone && entry.text === row.editText;

  const allRows = () => projects.flatMap((p) => p.rows);
  const inFocus = (row) => focus.some((entry) => sameRow(entry, row));
  const pick = (row) => ({ folder: row.folder, file: row.file, milestone: row.milestone, text: row.editText });

  // ---------- subtasks ----------

  // Within one load a row is known by its file and line; the server sends each row's parent's line.
  const sameFile = (a, b) => a.folder === b.folder && a.file === b.file;
  const rowKey = (row) => row.folder + '|' + row.file + '|' + row.line;
  const parentOf = (row) => (row.parentLine ? allRows().find((r) => sameFile(r, row) && r.line === row.parentLine) || null : null);

  // Every row nested under `row`, at any depth.
  function descendants(row) {
    const inFile = allRows().filter((r) => sameFile(r, row));
    const found = [];
    const under = (line) =>
      inFile.filter((r) => r.parentLine === line).forEach((r) => {
        found.push(r);
        under(r.line);
      });
    under(row.line);
    return found;
  }

  // How to show a row among `shown`: indented once for each of its ancestors that's also
  // shown, and naming its parent when that isn't, so a subtask is never mistaken for a task
  // of its own.
  function nesting(shown) {
    const keys = new Set(shown.map(rowKey));
    return (row) => {
      let depth = 0;
      for (let up = parentOf(row); up; up = parentOf(up)) if (keys.has(rowKey(up))) depth++;
      const parent = parentOf(row);
      return { depth: String(depth), sub: depth > 0, parent: parent && !keys.has(rowKey(parent)) ? parent.editText : '' };
    };
  }

  function pickableRow(row, nest) {
    available.push(row);
    return component(
      'plan-pick',
      Object.assign(nest(row), {
        index: available.length - 1,
        last: row.lastInMilestone,
        badge: row.status ? component('plan-badge', { className: badgeClass(row.type), status: row.status }) : '',
        // Formatted as in the Focus list, so links show as links rather than markdown.
        text: md.inline(displayDates(row.editText)),
        milestone: row.milestone,
      })
    );
  }

  function planBox({ key, suggested, title, path, count, items }) {
    const isCollapsed = collapsed.has(key);
    return component('plan-project', { suggested, collapsed: isCollapsed, expanded: !isCollapsed, key, title, path, count, items });
  }

  function pickLists() {
    available = [];
    const boxes = projects
      .map((project) => ({ project, rows: project.rows.filter((row) => row.available && !inFocus(row)) }))
      .filter((group) => group.rows.length)
      .map(({ project, rows }) => {
        const nest = nesting(rows);
        return planBox({
          key: 'pick:' + project.folder,
          suggested: project.suggested,
          title: project.name || parseFolder(project.folder).title,
          path: project.path,
          count: rows.length,
          items: rows.map((row) => pickableRow(row, nest)).join(''),
        });
      });
    return boxes.length ? component('card-stack', { items: boxes.join('') }) : component('empty-card', { message: 'Nothing left to assign.' });
  }

  // Everything in the focus: picked rows, then assigned ones. `index` is its place among the picks.
  function focusEntries() {
    const rows = allRows();
    const picked = focus.map((entry, index) => ({ row: rows.find((r) => sameRow(entry, r)), index }));
    return picked.concat(rows.filter((row) => row.assigned && !inFocus(row)).map((row) => ({ row, index: null })));
  }

  // An assigned row stays in the focus until its status changes, so it has no Remove button.
  function focusRow({ row, index }, nest) {
    return component(
      'plan-focus-row',
      Object.assign(nest(row), {
        checkbox: row.mark === null ? '' : status.checkbox(row),
        control: row.status ? status.control(row) : '',
        menu: status.rowMenu(row),
        removable: !row.assigned,
        index,
        text: md.inline(row.editText),
        milestone: row.milestone,
      })
    );
  }

  // The focus by project or tentacle, in the order each was first picked. Within one, rows
  // are in file order, so subtasks sit under their parents.
  function focusGroups() {
    const groups = new Map();
    focusEntries().forEach((entry) => {
      if (!groups.has(entry.row.folder)) groups.set(entry.row.folder, []);
      groups.get(entry.row.folder).push(entry);
    });
    const byPlace = (a, b) => (a.row.file === b.row.file ? a.row.line - b.row.line : a.row.file < b.row.file ? -1 : 1);
    return [...groups].map(([folder, entries]) => {
      entries.sort(byPlace);
      return { folder, entries, nest: nesting(entries.map((entry) => entry.row)) };
    });
  }

  function focusList() {
    const groups = focusGroups();
    if (!groups.length) return component('empty-card', { message: 'Click an item above to add it to the focus.' });
    // The files a box's items are from, as a project's items can come from more than one.
    const pathOf = (row) => (projects.find((p) => p.folder === row.folder && p.file === row.file) || {}).path;
    const boxes = groups.map(({ folder, entries, nest }) => {
      const first = entries[0].row;
      const paths = [...new Set(entries.map((entry) => pathOf(entry.row)).filter(Boolean))];
      return planBox({
        key: 'focus:' + folder,
        suggested: false,
        title: first.source || parseFolder(folder).title,
        path: paths.join(', '),
        count: entries.length,
        items: entries.map((entry) => focusRow(entry, nest)).join(''),
      });
    });
    return component('card-stack', { items: boxes.join('') });
  }

  function render() {
    contentEl.innerHTML = component('plan-page', { picks: pickLists(), focus: focusList() });
  }

  // Only the box changes, so nothing is redrawn.
  function toggleBox(button) {
    const box = button.closest('[data-box-key]');
    const nowCollapsed = box.classList.toggle('is-collapsed');
    button.setAttribute('aria-expanded', String(!nowCollapsed));
    if (nowCollapsed) collapsed.add(box.dataset.boxKey);
    else collapsed.delete(box.dataset.boxKey);
    remember(COLLAPSED_KEY, [...collapsed]);
  }

  contentEl.addEventListener('click', (e) => {
    const toggle = e.target.closest('[data-collapse]');
    if (toggle) return toggleBox(toggle);
    // A task comes and goes with its subtasks. One can still be added or removed on its own.
    const add = e.target.closest('[data-focus-add]');
    if (add) {
      const row = available[Number(add.dataset.focusAdd)];
      [row, ...descendants(row).filter((r) => r.available && !inFocus(r))].forEach((r) => focus.push(pick(r)));
    } else {
      const remove = e.target.closest('[data-focus-remove]');
      if (!remove) return;
      const entry = focus[Number(remove.dataset.focusRemove)];
      const row = allRows().find((r) => sameRow(entry, r));
      const going = row ? [row, ...descendants(row)] : [];
      focus = focus.filter((f) => f !== entry && !going.some((r) => sameRow(f, r)));
    }
    saveFocus();
    render();
  });

  contentEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    const error = e.target.querySelector('.form-error');
    error.hidden = true;
    if (!(await status.syncCheck())) return;
    try {
      // In the order shown, each with how many of its focused ancestors it sits under.
      const items = focusGroups().flatMap(({ entries, nest }) => entries.map(({ row }) => ({ folder: row.folder, text: row.editText, depth: Number(nest(row).depth) })));
      const result = await postJson('api/weekly-focus', { items });
      if (!result.ok) return showFormError(error, result.error || 'Could not save the focus.');
      focus = [];
      saveFocus();
      render();
      status.toast('Focus saved.');
      status.refresh(); // clears the menu's "due" highlight
    } catch (_) {
      showFormError(error, UNREACHABLE);
    }
  });

  function load() {
    return getJson('api/weekly-plan')
      .then((data) => {
        setDateFormat(data.dateFormat);
        status.setStatuses(data.statuses);
        projects = data.projects;
        // Anything deleted, cancelled or reworded elsewhere drops out of the list.
        focus = focus.filter((entry) => allRows().some((row) => sameRow(entry, row)));
        saveFocus();
        render();
      })
      .catch((err) => {
        contentEl.innerHTML = loadError('the plan', err);
      });
  }

  status.onChange(load);
  load();
})();
