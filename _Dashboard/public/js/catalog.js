// One catalog as a table: double-click a cell to edit it, the minus button deletes a record,
// and the plus button opens a blank record to type into. Return saves it and opens another;
// Esc stops. The Image column picks a picture from the entity's _Images, the Owner (or
// Tentacle) column a tentacle, and date columns have a calendar.
(function () {
  'use strict';
  const { markdown: md, status, component, element, getJson, postJson, loadError, clearSelection, inlineEditor, displayDate, setDateFormat, UNREACHABLE, showFormError, dateField, rules, escapeHtml } = window.PMS;

  const contentEl = document.getElementById('content');
  const titleEl = document.getElementById('page-title');
  const file = new URLSearchParams(location.search).get('file') || '';

  let catalog = null;
  let open = false; // an editor is showing, so the table mustn't redraw underneath it

  const isDate = (heading) => catalog.dateColumns.includes(heading);
  const isStoredDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value);
  const isImage = (heading) => /^image$/i.test(heading.trim());
  const isOwner = (heading) => /^(owner|tentacle)$/i.test(heading.trim());
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

  // The tentacle a cell names, by its ID or (as older catalogs have it) its name.
  const tentacleOf = (value) => catalog.tentacles.find((t) => same(t.id, value) || same(t.name, value)) || null;

  // How a value shows: dates in DATEFORMAT, the catalog number in bold, a tentacle as a link
  // to its page, and everything else as inline markdown, so [[IMAGE#...]] shows the picture
  // and links work.
  function cellHtml(heading, value, i) {
    if (i === 0) return component('catalog-number', { number: value });
    if (isDate(heading) && isStoredDate(value)) return md.inline(displayDate(value));
    const tentacle = isOwner(heading) && tentacleOf(value);
    if (tentacle) return component('inventory-ref', { id: tentacle.id, name: tentacle.name, ink: rules.INVENTORY_INKS.tentacle, href: 'tentacle.html?id=' + encodeURIComponent(tentacle.id) });
    return md.inline(value);
  }

  // The text in an edit box: a date in DATEFORMAT, a tentacle as its ID, anything else as stored.
  function editText(heading, value) {
    if (isDate(heading) && isStoredDate(value)) return displayDate(value);
    const tentacle = isOwner(heading) && tentacleOf(value);
    return tentacle ? tentacle.id : value;
  }

  // ---------- fields ----------

  // The field for a column: `attrs` marks it (data-new on a new record), and every field has
  // the inline-field class the editors look for.
  function fieldHtml(heading, value, attrs = '') {
    if (isImage(heading)) return component('image-picker', { attrs, face: pickerFace(value) });
    if (isOwner(heading)) {
      const tentacle = tentacleOf(value);
      const options = [{ value: '', label: '' }]
        .concat(catalog.tentacles.map((t) => ({ value: t.id, label: '  '.repeat(t.level) + t.id + ' · ' + t.name })))
        // Text typed by hand that isn't a tentacle stays selectable, so editing doesn't lose it.
        .concat(value && !tentacle ? [{ value, label: value }] : []);
      const chosen = tentacle ? tentacle.id : value;
      return component('catalog-select', { attrs, options: options.map((o) => component('option', { value: o.value, label: o.label, selected: o.value === chosen })).join('') });
    }
    const input = component('catalog-input', { attrs, placeholder: isDate(heading) ? catalog.dateFormat : heading });
    return isDate(heading) ? dateField(input, isStoredDate(value) ? value : '') : input;
  }

  // ---------- the image picker ----------

  // A picture from the entity's _Images, chosen from a menu whose folders open beside it. Its
  // value is the [[IMAGE#path]] link the cell holds.
  const IMAGE_LINK = /^\[\[IMAGE#([^\]|]+)(?:\|[^\]]*)?\]\]$/;
  const imageSrc = (path) => 'images/' + path.split('/').map(encodeURIComponent).join('/');
  const nameOf = (path) => path.split('/').pop();

  function pickerFace(value) {
    const m = String(value || '').trim().match(IMAGE_LINK);
    if (m) return component('image-picker-face', { src: imageSrc(m[1].trim()), label: nameOf(m[1].trim()) });
    return component('image-picker-face', { label: value ? value : 'No image', empty: !value });
  }

  // The folder in the image tree at `path` ('' for _Images itself).
  function folderAt(path) {
    let folder = catalog.images;
    for (const part of path ? path.split('/') : []) folder = (folder.folders || []).find((f) => f.name === part) || { folders: [], images: [] };
    return folder;
  }

  let menus = []; // the open panels, from the top level out
  let pickerOpen = null; // the picker button they belong to
  let pickerAt = null; // where it was when they opened

  function closeMenus() {
    menus.forEach((m) => m.remove());
    menus = [];
    if (pickerOpen) pickerOpen.setAttribute('aria-expanded', 'false');
    pickerOpen = null;
  }

  // Opens the panel for folder `path` beside `anchor`: below the picker for the top level, to
  // the right of a folder's row for the rest. Deeper panels than `depth` are closed first.
  function openPanel(path, anchor, depth) {
    menus.slice(depth).forEach((m) => m.remove());
    menus = menus.slice(0, depth);
    const folder = folderAt(path);
    const items =
      (depth === 0 ? component('image-menu-none') : '') +
      folder.folders.map((f) => component('image-menu-folder', { path: f.path, name: f.name })).join('') +
      folder.images.map((img) => component('image-menu-image', { path: img.path, name: img.name, src: imageSrc(img.path) })).join('');
    const panel = element('image-menu', { items: items || component('image-menu-empty') });
    document.body.appendChild(panel);
    const box = anchor.getBoundingClientRect();
    const left = depth === 0 ? box.left : box.right + 2;
    const top = depth === 0 ? box.bottom + 4 : box.top - 6;
    panel.style.left = Math.max(8, Math.min(left, window.innerWidth - panel.offsetWidth - 8)) + 'px';
    panel.style.top = Math.max(8, Math.min(top, window.innerHeight - panel.offsetHeight - 8)) + 'px';
    panel.dataset.depth = String(depth);
    menus.push(panel);
    return panel;
  }

  function choose(value) {
    const picker = pickerOpen;
    closeMenus();
    if (!picker) return;
    picker.value = value;
    picker.innerHTML = pickerFace(value);
    picker.focus();
  }

  document.addEventListener('click', (e) => {
    const picker = e.target.closest('[data-image-picker]');
    if (picker) {
      e.preventDefault();
      const wasOpen = pickerOpen === picker;
      closeMenus();
      if (wasOpen) return;
      pickerOpen = picker;
      pickerAt = picker.getBoundingClientRect();
      picker.setAttribute('aria-expanded', 'true');
      const first = openPanel('', picker, 0).querySelector('button');
      if (first) first.focus();
      return;
    }
    const folder = e.target.closest('[data-image-folder]');
    if (folder) return openPanel(folder.dataset.imageFolder, folder, Number(folder.closest('.image-menu').dataset.depth) + 1);
    const image = e.target.closest('[data-image-choice]');
    if (image) return choose(image.dataset.imageChoice ? '[[IMAGE#' + image.dataset.imageChoice + ']]' : '');
    if (menus.length && !e.target.closest('.image-menu')) closeMenus();
  });

  // Pointing at a folder opens it, as menus with sub-menus do.
  document.addEventListener('pointerover', (e) => {
    const folder = e.target.closest('[data-image-folder]');
    const panel = folder && folder.closest('.image-menu');
    if (!panel) return;
    const depth = Number(panel.dataset.depth) + 1;
    if (menus[depth] && menus[depth].dataset.path === folder.dataset.imageFolder) return;
    openPanel(folder.dataset.imageFolder, folder, depth).dataset.path = folder.dataset.imageFolder;
  });

  // Esc closes the menus without closing the editor around the picker.
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || !menus.length) return;
      e.stopPropagation();
      const picker = pickerOpen;
      closeMenus();
      if (picker) picker.focus();
    },
    true
  );
  window.addEventListener('resize', closeMenus);
  // Scrolling the page or the table moves the picker away from its menu, so the menu closes.
  // Focusing the picker can scroll the table a little on its own, so that alone doesn't count.
  window.addEventListener(
    'scroll',
    () => {
      if (!pickerOpen) return;
      const box = pickerOpen.getBoundingClientRect();
      if (Math.abs(box.left - pickerAt.left) > 2 || Math.abs(box.top - pickerAt.top) > 2) closeMenus();
    },
    true
  );

  // ---------- the table ----------

  function render() {
    closeMenus();
    const { columns, rows } = catalog;
    contentEl.innerHTML =
      component('catalog-heading', { title: catalog.tag + ' records', count: rows.length, action: 'data-add-record', label: 'Add a record' }) +
      component('catalog-table', {
        head: columns.map((label) => component('label-head', { label })).join(''),
        rows: rows.length
          ? rows
              .map((row, index) =>
                component('label-row', {
                  index,
                  cells: row.map((value, i) => component('label-cell', { key: String(i), content: cellHtml(columns[i], value, i) })).join(''),
                  actions: component('label-actions', { noun: 'record', name: row[0] }),
                })
              )
              .join('')
          : component('label-no-rows', { span: columns.length + 1 }),
      });
  }

  function load() {
    return getJson('api/catalog?file=' + encodeURIComponent(file))
      .then((data) => {
        catalog = data;
        setDateFormat(data.dateFormat);
        titleEl.textContent = data.name;
        document.title = data.name + ' · Octapu System';
        if (open) return;
        render();
        showTarget();
      })
      .catch((err) => {
        titleEl.textContent = 'Catalog not found';
        contentEl.innerHTML = loadError('this catalog', err);
      });
  }

  // A link from the Timeline names a record by its number (`id`): the first load scrolls to
  // it and outlines it.
  const targetId = new URLSearchParams(location.search).get('id');
  let targetShown = false;
  function showTarget() {
    if (!targetId || targetShown) return;
    targetShown = true;
    const index = catalog.rows.findIndex((row) => row[0].trim().toLowerCase() === targetId.trim().toLowerCase());
    const row = index === -1 ? null : contentEl.querySelector('tr[data-index="' + index + '"]');
    if (!row) return;
    row.classList.add('is-target');
    row.scrollIntoView({ block: 'center' });
  }

  const post = (fields) => postJson('api/catalog-row', Object.assign({ file }, fields));

  // ---------- editing a cell ----------

  function startEditing(cell) {
    const index = Number(cell.closest('tr').dataset.index);
    const at = Number(cell.dataset.cell);
    const row = catalog.rows[index];
    const heading = catalog.columns[at];
    const from = editText(heading, row[at]);
    open = true;
    const field = inlineEditor({
      host: cell,
      field: at === 0 ? component('catalog-input', { attrs: '', placeholder: heading }) : fieldHtml(heading, row[at]),
      value: from,
      unchanged: (f) => f.value.trim() === from.trim(),
      send: (f) => post({ action: 'update', index, number: row[0], column: heading, to: f.value }),
      onSaved: () => {
        open = false;
        return load();
      },
      onCancel: () => {
        open = false;
        render();
      },
      submitsOn: () => !menus.length,
    });
    // The image picker opens straight away, as there's nothing to type.
    if (isImage(heading) && at !== 0) field.click();
  }

  // ---------- adding records ----------

  // A blank record at the bottom of the table, with the next catalog number filled in.
  function startAdding() {
    const { columns } = catalog;
    const body = contentEl.querySelector('tbody');
    body.querySelectorAll('td.empty').forEach((el) => el.closest('tr').remove()); // "No rows yet."
    const row = element('catalog-new-row', {
      cells: columns
        .map((label, index) => {
          const attrs = 'data-new="' + index + '" aria-label="' + escapeHtml(label) + '"';
          return component('catalog-new-cell', { field: index === 0 ? component('catalog-input', { attrs, placeholder: label }) : fieldHtml(label, '', attrs) });
        })
        .join(''),
    });
    const hint = element('catalog-new-hint', { span: columns.length + 1 });
    body.append(row, hint);
    const fields = Array.from(row.querySelectorAll('[data-new]'));
    fields[0].value = catalog.next;
    open = true;
    let finished = false;

    const stop = () => {
      if (finished) return;
      finished = true;
      open = false;
      render();
    };
    // Nothing typed or chosen but the catalog number it was given.
    const blank = () => fields.every((f, i) => !f.value.trim() || (i === 0 && f.value.trim() === catalog.next));

    async function save() {
      if (blank()) return stop();
      const error = hint.querySelector('.form-error');
      error.hidden = true;
      try {
        const result = await post({ action: 'add', values: fields.map((f) => f.value) });
        if (!result.ok) return showFormError(error, result.error || 'Could not save that.');
        finished = true;
        open = false;
        await load();
        startAdding();
      } catch (_) {
        showFormError(error, UNREACHABLE);
      }
    }

    row.addEventListener('keydown', (e) => {
      if (menus.length) return; // the image menu has the keys while it's open
      if (e.key === 'Escape') stop();
      else if (e.key === 'Enter' && !e.target.closest('[data-image-picker]')) {
        e.preventDefault();
        save();
      }
    });
    // Leaving the record, by clicking elsewhere, removes it if nothing was typed. The image
    // menu and the calendar are part of it.
    row.addEventListener('focusout', (e) => {
      const to = e.relatedTarget;
      if (!row.contains(to) && !(to && to.closest && to.closest('.image-menu')) && !menus.length && blank()) stop();
    });
    (fields[1] || fields[0]).focus();
    row.scrollIntoView({ block: 'nearest' });
  }

  async function removeRecord(index) {
    const row = catalog.rows[index];
    const title = row[catalog.columns.indexOf('Title')];
    if (!(await status.confirmDelete(row[0] + (title ? ' · ' + title : ''), 'Delete this record?'))) return;
    try {
      const result = await post({ action: 'delete', index, number: row[0] });
      if (!result.ok) status.toast(result.error || 'Could not delete that.');
      await load();
    } catch (_) {
      status.toast(UNREACHABLE);
    }
  }

  contentEl.addEventListener('dblclick', (e) => {
    const cell = e.target.closest('[data-cell]');
    if (open || !cell || e.target.closest('input, button, select, a')) return;
    clearSelection();
    startEditing(cell);
  });

  contentEl.addEventListener('click', (e) => {
    if (open) return;
    if (e.target.closest('[data-add-record]')) return startAdding();
    const remove = e.target.closest('[data-remove]');
    if (remove) removeRecord(Number(remove.closest('tr').dataset.index));
  });

  status.onChange(load);
  load();
})();
