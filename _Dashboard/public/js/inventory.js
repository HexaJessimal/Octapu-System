// One Inventory CSV as a table, like a catalog: double-click a cell to edit it, the minus button
// deletes a row and the plus button above opens a blank row to type into. Return saves it and
// opens another; Esc stops. Grouped tables (Recipes, Transactions) also have an Add a line
// button on each row, for another line with the same ID.
(function () {
  'use strict';
  const { markdown: md, escapeHtml, status, component, element, getJson, postJson, loadError, clearSelection, inlineEditor, displayDate, setDateFormat, showFormError, UNREACHABLE, rules } = window.PMS;

  const contentEl = document.getElementById('content');
  const titleEl = document.getElementById('page-title');
  const tableName = new URLSearchParams(location.search).get('table') || '';

  let data = null;
  let open = false; // an editor is showing, so the table mustn't redraw underneath it

  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const ITEM_TABLES = { material: 'materials', product: 'products' };
  const isStoredDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value);
  const readNumber = (value) => {
    const text = String(value).trim().replace(/^([-−]?)\s*£/, '$1').replace(/,/g, '').replace(/^−/, '-');
    return /^-?(\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : null;
  };

  // The table's own column for a heading, or a plain text column for one added by hand.
  const columnOf = (heading) => data.schema.find((c) => same(c.name, heading)) || { name: heading, kind: 'text' };
  const idColumn = () => data.schema.find((c) => c.kind === 'id').name;
  const at = (heading) => data.columns.findIndex((h) => same(h, heading));
  const valueIn = (row, heading) => (at(heading) === -1 ? '' : row[at(heading)]);

  // ---------- showing values ----------

  // The name beside an ID from another table, from its dropdown's label ("M1 · Sand Buns").
  function nameOf(list, id) {
    const found = (list || []).find((o) => same(o.value, id));
    return found ? found.label.replace(/^[^·]*·\s*/, '') : '';
  }
  const listFor = (column, row) => {
    if (column.kind === 'tentacle') return data.choices.tentacles;
    if (column.kind === 'ref') return data.choices[column.table];
    if (column.kind === 'item') return data.choices[ITEM_TABLES[String(row[column.by] || '').toLowerCase()]] || [];
    return null;
  };
  // A row as an object by column name, for the choices that depend on another column.
  const asObject = (row) => Object.fromEntries(data.columns.map((h, i) => [columnOf(h).name, row[i]]));

  // In a grouped table, a row with the same ID as the one above is another line of the same
  // transaction or recipe. The file is unchanged: it's only shown as one group.
  const continues = (index) => data.grouped && index > 0 && valueIn(data.rows[index - 1], idColumn()) === valueIn(data.rows[index], idColumn());
  const groupClass = (index) => (!data.grouped || index === 0 ? '' : continues(index) ? 'is-group-line' : 'is-group-start');

  function cellHtml(heading, value, row, index) {
    const column = columnOf(heading);
    if (!value) return '';
    // A group's later lines leave out its ID, date, tentacle and a recipe's product, which the
  // first line shows.
    if ((['id', 'date', 'tentacle'].includes(column.kind) || column.shared) && continues(index)) return '';
    if (column.kind === 'id') return component('inventory-id', { id: value });
    if (column.kind === 'date') return isStoredDate(value) ? md.inline(displayDate(value)) : md.inline(value);
    if (column.kind === 'links')
      return value
        .split(',')
        .map((link) => link.trim())
        .filter(Boolean)
        .map((link) => (/^https?:\/\/\S+$/i.test(link) ? component('inventory-link', { href: link, label: link.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '') }) : md.inline(link)))
        .join('<br>');
    // A tentacle's ID says enough in a narrow table, so its name is only on hover.
    if (column.kind === 'tentacle') return component('inventory-ref', { id: value, title: nameOf(listFor(column, asObject(row)), value) });
    if (['ref', 'item'].includes(column.kind)) return component('inventory-ref', { id: value, name: nameOf(listFor(column, asObject(row)), value) });
    if (column.kind === 'money') {
      const n = readNumber(value);
      return n === null ? md.inline(value) : component('inventory-money', { text: rules.formatMoney(n), out: n < 0 });
    }
    if (column.kind === 'quantity' || column.kind === 'amount') {
      const n = readNumber(value);
      return n === null ? md.inline(value) : escapeHtml(rules.formatQuantity(n));
    }
    if (column.name === 'Status') return component('inventory-status', { state: value.toLowerCase(), text: value });
    return md.inline(value);
  }

  function figureHtml(kind, value, incomplete) {
    if (value === null || value === undefined) return component('inventory-figure', { text: '—' });
    const text = kind === 'quantity' ? rules.formatQuantity(value) : rules.formatMoney(value, kind === 'unit');
    const unsure = incomplete && kind === 'unit';
    return component('inventory-figure', {
      text: unsure ? text + '*' : text,
      incomplete: unsure,
      title: unsure ? 'Something in its recipe has no cost yet, so this leaves it out.' : '',
    });
  }

  function render() {
    const { columns, rows, computed, figures } = data;
    const span = columns.length + computed.length + 1;
    contentEl.innerHTML =
      component('catalog-heading', { title: data.title, count: rows.length, action: 'data-add-record', label: 'Add a ' + data.noun }) +
      (data.missing ? component('inventory-note', { text: 'There is no ' + data.file + ' in _Inventory yet. Adding the first row makes it.' }) : '') +
      component('catalog-table', {
        head: columns.map((label) => component('label-head', { label })).join('') + computed.map((c) => component('inventory-figure-head', { label: c.label })).join(''),
        rows: rows.length
          ? rows
              .map((row, index) =>
                component('label-row', {
                  index,
                  className: groupClass(index),
                  cells:
                    row.map((value, i) => component('label-cell', { key: String(i), content: cellHtml(columns[i], value, row, index) })).join('') +
                    computed.map((c, i) => figureHtml(c.kind, figures[index] && figures[index].values[i], figures[index] && figures[index].incomplete)).join(''),
                  // Every line can be deleted. Add a line is on a group's first line only.
                  actions: component('inventory-actions', { addLine: data.grouped && !continues(index), id: valueIn(row, idColumn()), noun: data.noun }),
                })
              )
              .join('')
          : component('label-no-rows', { span }),
      });
  }

  function load() {
    return getJson('api/inventory?table=' + encodeURIComponent(tableName))
      .then((result) => {
        data = result;
        setDateFormat(data.dateFormat);
        titleEl.textContent = data.title;
        document.title = data.title + ' · Octapu System';
        if (!open) render();
      })
      .catch((err) => {
        titleEl.textContent = 'Inventory table not found';
        contentEl.innerHTML = loadError('this table', err);
      });
  }

  const post = (fields) => postJson('api/inventory-row', Object.assign({ table: tableName }, fields));

  // ---------- fields ----------

  // A dropdown's choices for a column, given the rest of the row, or null for a text box. A
  // column that can be empty starts with a blank choice.
  function optionsFor(column, row) {
    const list = column.kind === 'choice' ? column.choices.map((c) => ({ value: c, label: c })) : listFor(column, row);
    if (!list) return null;
    return (column.required ? [] : [{ value: '', label: '' }]).concat(list);
  }

  function fieldHtml(column, row) {
    const options = optionsFor(column, row);
    if (!options) {
      const placeholder = column.kind === 'date' ? data.dateFormat : column.kind === 'money' ? '£, - for money out' : column.kind === 'links' ? 'Links, split by commas' : column.name;
      return component('inventory-input', { name: column.name, placeholder });
    }
    // A value typed by hand that isn't a choice stays selectable, so editing doesn't lose it.
    const value = row[column.name] || '';
    const all = !value || options.some((o) => same(o.value, value)) ? options : options.concat({ value, label: value });
    return component('inventory-select', { name: column.name, options: all.map((o) => component('option', { value: o.value, label: o.label, selected: same(o.value, value) })).join('') });
  }

  // The text a field starts with: a date in DATEFORMAT, a choice as it's offered, anything else as stored.
  function startValue(column, value, row) {
    if (column.kind === 'date' && isStoredDate(value)) return displayDate(value);
    const options = optionsFor(column, row);
    const found = options && options.find((o) => same(o.value, value));
    return found ? found.value : value;
  }

  // A Type, its Item and a transaction's Quantity are edited together, as each depends on the others.
  function linkedColumns() {
    const item = data.schema.find((c) => c.kind === 'item');
    if (!item) return [];
    return [item.by, item.name].concat(tableName === 'transactions' ? ['Quantity'] : []).filter((h) => at(h) !== -1);
  }

  // Choosing a Type swaps its Item's choices, keeping the item if the new list has it. The list
  // is also drawn once straight away, from the Type the dropdown shows: a new recipe line's Mat
  // Type starts on Material without being chosen, so no change event comes.
  function followType(host, row) {
    const item = data.schema.find((c) => c.kind === 'item');
    const typeField = item && host.querySelector(`[data-field="${item.by}"]`);
    const itemField = item && host.querySelector(`[data-field="${item.name}"]`);
    if (!typeField || !itemField) return;
    // Only the options change, so a cell editor holding the field keeps working.
    const redraw = () => {
      const kept = itemField.value || row[item.name] || '';
      const values = Object.assign({}, row, { [item.by]: typeField.value, [item.name]: kept });
      const fresh = document.createElement('div');
      fresh.innerHTML = fieldHtml(item, values);
      itemField.innerHTML = fresh.firstElementChild.innerHTML;
      const match = optionsFor(item, values).find((o) => o.value.toLowerCase() === kept.toLowerCase());
      itemField.value = match ? match.value : '';
    };
    redraw();
    typeField.addEventListener('change', () => {
      redraw();
      itemField.focus();
    });
  }

  // ---------- editing a cell ----------

  function startEditing(cell) {
    const index = Number(cell.closest('tr').dataset.index);
    const row = data.rows[index];
    const heading = data.columns[Number(cell.dataset.cell)];
    const column = columnOf(heading);
    const record = asObject(row);
    const id = valueIn(row, idColumn());
    const linked = linkedColumns();
    const together = linked.includes(column.name) ? linked : [column.name];
    // The clicked column's field comes first, as the editor focuses it and listens to it.
    const order = [column.name, ...together.filter((h) => h !== column.name)];
    const field =
      order.length === 1
        ? fieldHtml(column, record)
        : component('inventory-linked', {
            fields: order.map((h) => component('inventory-linked-field', { label: h, field: fieldHtml(columnOf(h), record) })).join(''),
          });
    const starts = Object.fromEntries(order.map((h) => [h, startValue(columnOf(h), record[columnOf(h).name] || '', record)]));
    const valueOf = (h) => (cell.querySelector(`[data-field="${h}"]`) || { value: '' }).value;
    open = true;
    const first = inlineEditor({
      host: cell,
      field,
      value: starts[column.name],
      unchanged: () => order.every((h) => valueOf(h).trim() === String(starts[h]).trim()),
      send: () => post({ action: 'update', index, id, column: column.name, to: valueOf(column.name), more: Object.fromEntries(order.slice(1).map((h) => [h, valueOf(h)])) }),
      onSaved: () => {
        open = false;
        return load();
      },
      onCancel: () => {
        open = false;
        render();
      },
      submitsOn: () => true,
    });
    order.slice(1).forEach((h) => {
      const other = cell.querySelector(`[data-field="${h}"]`);
      other.value = starts[h];
      // Return and Esc work from any of the fields.
      other.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          first.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, bubbles: true }));
        }
      });
    });
    followType(cell, record);
  }

  // ---------- adding rows ----------

  // A blank row at the bottom of the table, with the next ID and today's date filled in. Given
  // `group`, the index of a grouped row, it's another line of that row instead, placed after the
  // group's last line, with its ID fixed and its date, tentacle or product copied.
  function startAdding(group) {
    const { columns } = data;
    const body = contentEl.querySelector('tbody');
    body.querySelectorAll('td.empty').forEach((el) => el.closest('tr').remove()); // "No rows yet."
    const idName = idColumn();
    const source = group === undefined ? null : asObject(data.rows[group]);
    const copied = source ? Object.fromEntries(['Date Added', 'Tentacle', 'Cat ID'].map((h) => [h, source[h] || ''])) : {};
    const today = new Date();
    const todayText = displayDate([today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-'));
    const row = element('inventory-new-row', {
      cells: columns
        .map((heading) => {
          const column = columnOf(heading);
          if (source && column.name === idName) return component('inventory-fixed-cell', { text: source[idName] });
          return component('inventory-new-cell', { field: fieldHtml(column, copied) });
        })
        .join(''),
    });
    const hint = element('catalog-new-hint', { span: columns.length + data.computed.length + 1 });
    if (source) {
      const lines = Array.from(body.querySelectorAll('tr[data-index]')).filter((tr) => valueIn(data.rows[Number(tr.dataset.index)], idName) === source[idName]);
      lines[lines.length - 1].after(row, hint);
    } else body.append(row, hint);
    const fields = Array.from(row.querySelectorAll('[data-field]'));
    const fieldFor = (h) => fields.find((f) => f.dataset.field === h);
    // Starting values: the next ID, today, and anything copied from the group.
    if (!source && fieldFor(idName)) fieldFor(idName).value = data.next;
    if (fieldFor('Date Added')) fieldFor('Date Added').value = copied['Date Added'] ? displayDate(copied['Date Added']) : todayText;
    // A column with a usual value, such as Status, starts on it.
    data.schema.filter((c) => c.fallback && fieldFor(c.name)).forEach((c) => (fieldFor(c.name).value = c.fallback));
    Object.entries(copied).forEach(([h, v]) => {
      if (h !== 'Date Added' && fieldFor(h) && v) fieldFor(h).value = startValue(columnOf(h), v, copied);
    });
    followType(row, copied);
    open = true;
    let finished = false;
    const starting = new Map(fields.map((f) => [f, f.value]));

    const stop = () => {
      if (finished) return;
      finished = true;
      open = false;
      render();
    };
    // Nothing changed from what it was given.
    const blank = () => Array.from(row.querySelectorAll('[data-field]')).every((f) => f.value.trim() === String(starting.get(f) ?? '').trim());

    async function save() {
      if (blank()) return stop();
      const error = hint.querySelector('.form-error');
      error.hidden = true;
      const values = Object.fromEntries(Array.from(row.querySelectorAll('[data-field]')).map((f) => [f.dataset.field, f.value]));
      try {
        const result = source
          ? await post({ action: 'line', index: group, id: source[idName], values })
          : await post({ action: 'add', values });
        if (!result.ok) return showFormError(error, result.error || 'Could not save that.');
        finished = true;
        open = false;
        await load();
        if (source) {
          // The next line of the same group, which may have moved down a row.
          const again = data.rows.findIndex((r) => valueIn(r, idName) === source[idName]);
          if (again !== -1) startAdding(again);
        } else startAdding();
      } catch (_) {
        showFormError(error, UNREACHABLE);
      }
    }

    row.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') stop();
      else if (e.key === 'Enter') {
        e.preventDefault();
        save();
      }
    });
    // Leaving the row, by clicking elsewhere, removes it if nothing was typed.
    row.addEventListener('focusout', (e) => {
      if (!row.contains(e.relatedTarget) && blank()) stop();
    });
    const firstEmpty = fields.find((f) => f.dataset.field !== 'Date Added' && f.dataset.field !== idName && !f.value) || fields[0];
    firstEmpty.focus();
    row.scrollIntoView({ block: 'nearest' });
  }

  async function removeRow(index) {
    const row = data.rows[index];
    const id = valueIn(row, idColumn());
    const name = valueIn(row, 'Name') || valueIn(row, 'Notes');
    if (!(await status.confirmDelete(id + (name ? ' · ' + name : ''), 'Delete this ' + data.noun + '?'))) return;
    try {
      const result = await post({ action: 'delete', index, id });
      if (!result.ok) status.toast(result.error || 'Could not delete that.');
      await load();
    } catch (_) {
      status.toast(UNREACHABLE);
    }
  }

  contentEl.addEventListener('dblclick', (e) => {
    const cell = e.target.closest('[data-cell]');
    if (open || !cell || e.target.closest('input, select, button, a')) return;
    clearSelection();
    startEditing(cell);
  });

  contentEl.addEventListener('click', (e) => {
    if (open) return;
    if (e.target.closest('[data-add-record]')) return startAdding();
    const line = e.target.closest('[data-add-line]');
    if (line) return startAdding(Number(line.closest('tr').dataset.index));
    const remove = e.target.closest('[data-remove]');
    if (remove) removeRow(Number(remove.closest('tr').dataset.index));
  });

  status.onChange(load);
  load();
})();
