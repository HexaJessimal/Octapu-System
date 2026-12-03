// Networking pages: the contacts in Contacts.md or the events in Events.md, as cards of editable
// fields, and a Scratchpad of everything else in the file.
(function () {
  'use strict';
  const { markdown: md, status, editing, documentView, changes, component, escapeHtml, getJson, normalText, hashReference, setViewInAddress, loadError, UNREACHABLE, formDialog } = window.PMS;

  const contentEl = document.getElementById('content');
  const titleEl = document.getElementById('page-title');
  const toggles = Array.from(document.querySelectorAll('[data-view]'));
  const params = new URLSearchParams(location.search);
  const page = params.get('page') === 'events' ? 'events' : 'contacts';
  const contacts = page === 'contacts';
  // Contacts.md lists two ## sections, each on its own tab: Contacts (the `list` view, the
  // default) and Leads. Everything else about them is the same.
  const LISTS = contacts ? { list: { heading: 'Contacts', noun: 'contact' }, leads: { heading: 'Leads', noun: 'lead' } } : {};
  const listViews = ['list', ...Object.keys(LISTS).filter((v) => v !== 'list')];
  let view = changes.viewNames(['scratchpad', 'raw'].concat(contacts ? ['leads'] : [])).includes(params.get('view')) ? params.get('view') : 'list';
  const isListView = () => listViews.includes(view);
  // The open tab's ## section as the file spells it (or as it will be added), and its noun.
  const listOf = () => LISTS[view] || LISTS.list;
  const sectionName = () => doc.sectionNames.find((name) => normalText(name) === normalText(listOf().heading)) || listOf().heading;
  const noun = () => (contacts ? listOf().noun : doc.noun);

  md.setNetworkingPage(page);

  let doc = null;
  let shown = []; // the entries on screen, indexed by data-entry
  let highlighted = null; // the title of the entry a [[reference]] led to

  // ---------- folding, search, sort and pages ----------

  // Cards start folded unless flagged for review. A card opened or closed stays that way
  // while the page is open (through edits and reloads), but not on the next visit.
  const folded = new Map(); // title → open
  const isOpen = (entry) => (folded.has(entry.title) ? folded.get(entry.title) : Boolean(entry.flagged || entry.title === highlighted));
  let search = '';
  // Contacts sort A–Z or Z–A. Events also keep their own order, by date (Upcoming soonest
  // first, Past latest first), which they start in. Each browser remembers the choice.
  const SORTS = contacts ? ['asc', 'desc'] : ['date', 'asc', 'desc'];
  const SORT_LABELS = { date: 'By date', asc: 'A–Z', desc: 'Z–A' };
  const SORT_KEY = 'pms.' + page + '.sort.' + (window.PMS_ENTITY || '');
  let sort = SORTS[0];
  try {
    const saved = localStorage.getItem(SORT_KEY);
    if (SORTS.includes(saved)) sort = saved;
  } catch (_) {
    /* storage unavailable: the first order */
  }
  const sortLabel = () => SORT_LABELS[sort];
  const matchesSearch = (entry) => !search || normalText(entry.title).includes(normalText(search));
  const byName = (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }) * (sort === 'desc' ? -1 : 1);
  const sorted = (entries) => (sort === 'date' ? entries : entries.slice().sort(byName));
  // 50 cards to a page, across the headings. A search, sort, filter or tab starts on the first.
  const PAGE_SIZE = 50;
  let pageNo = 1;

  function setView(next) {
    editing.close();
    highlighted = null;
    view = next;
    pageNo = 1;
    setViewInAddress(view, 'list');
    draw();
  }

  toggles.forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

  // An event's dates and Booking Status have their own controls. A value the dashboard can't
  // read is shown as it is, in the error colour, until it's changed or Compatibility fixes it.
  const BOOKING_STATUSES = ['Proposed', 'Applied', 'Booked', 'Declined'];
  function ownControlRow(field, entry) {
    const value = field.value.trim();
    if (field.kind === 'choice' && field.valid) {
      // Blank is Proposed, as the server reads it. An event still written with the old Yes/No
      // fields shows the status they give, until Compatibility writes it in.
      const current = value || entry.progress.charAt(0).toUpperCase() + entry.progress.slice(1);
      const options = BOOKING_STATUSES.map((s) => component('option', { value: s, label: s, selected: s === current })).join('');
      return component('entry-value', { label: field.label, body: component('entry-choice', { label: field.label, options }) });
    }
    const text = !field.valid ? escapeHtml(value) : value ? escapeHtml(window.PMS.displayDates(value).replace(/ to /, ' – ')) : 'Not set';
    const edit = field.kind === 'choice' ? '' : component('entry-date-edit', { label: field.label, set: Boolean(value), action: (value ? 'Change ' : 'Add ') + field.label });
    return component('entry-value', { label: field.label, invalid: !field.valid, body: text + edit });
  }

  // An entry's Tasks work like a task list: the plus button adds a row at a time (Tab nests
  // it), and each row is edited, nested and dragged on its own. Double-clicking around the
  // rows still edits the whole field.
  function tasksRow(field, entry) {
    const options = Object.assign(documentView.renderOptions(doc, field.value.split('\n').map((_, k) => field.bodyLine + k)), {
      dragRows: true,
      editAttrs: (item) => editing.attrs('todo', item.line, item.editText),
    });
    return component('entry-tasks', {
      label: field.label,
      add: documentView.addButton('entry-task', 'Add a task', { line: entry.line, title: entry.title }),
      attrs: editing.attrs('field', field.line, field.value),
      missing: field.missing,
      body: field.value ? md.render(field.value, options) : component('no-tasks', { message: 'No tasks yet.' }),
    });
  }

  // Double-click a value to edit it. Statuses and checkboxes work as elsewhere.
  function fieldRow(field, entry) {
    if (field.kind) return ownControlRow(field, entry);
    if (field.label && /^tasks$/i.test(field.label)) return tasksRow(field, entry);
    const body = field.value
      ? md.render(field.value, documentView.renderOptions(doc, field.value.split('\n').map((_, k) => field.bodyLine + k)))
      : component('no-tasks', { message: 'Double-click to add.' });
    return component('entry-field', { intro: field.label === null, label: field.label, attrs: editing.attrs('field', field.line, field.value), missing: field.missing, body });
  }

  // ---------- events: how far each has got, and filtering by it ----------

  // `progress` comes from the server: each event's Booking Status, in lower case.
  const FILTERS = [{ key: 'all', label: 'All' }].concat(BOOKING_STATUSES.map((s) => ({ key: s.toLowerCase(), label: s })));
  // Kept in the address's query, as the # is used for links to an entry. An address saved
  // before Booking Status may say `open`, which is now Proposed.
  const askedFilter = params.get('filter') === 'open' ? 'proposed' : params.get('filter');
  let filter = FILTERS.some((f) => f.key === askedFilter) ? askedFilter : 'all';

  function setFilter(next) {
    filter = next;
    pageNo = 1;
    const query = new URLSearchParams(location.search);
    if (filter === 'all') query.delete('filter');
    else query.set('filter', filter);
    history.replaceState(null, '', '?' + query.toString() + location.hash);
    draw();
  }

  // Contacts have no progress, so the filter only applies on the Events page.
  const passes = (entry) => page !== 'events' || filter === 'all' || entry.progress === filter;

  function filterChips() {
    const all = doc.sections.flatMap((s) => s.entries).concat(doc.past);
    const chips = FILTERS.map(({ key, label }) =>
      component('event-filter', { key, label, pressed: String(key === filter), count: key === 'all' ? all.length : all.filter((e) => e.progress === key).length })
    );
    return component('event-filters', { chips: chips.join('') });
  }

  function entryCard(entry) {
    shown.push(entry);
    const open = isOpen(entry);
    return component('entry-card', Object.assign(documentView.sectionReview(doc, entry.line, entry.title, entry.reviewed, entry.flagged), {
      collapsible: true,
      collapsed: !open,
      expanded: String(open),
      flagged: entry.flagged,
      progress: entry.progress && entry.progress !== 'proposed' ? entry.progress : '',
      target: entry.title === highlighted,
      index: shown.length - 1,
      attrs: editing.attrs('entry', entry.line, entry.title),
      title: md.inline(entry.title),
      noun: noun(),
      name: entry.title,
      fields: entry.fields.map((field) => fieldRow(field, entry)).join(''),
    }));
  }

  // A heading with how many it holds in all, and the cards of it on this page.
  function section(title, count, entries) {
    return component('section-heading', { title, after: component('count', { count }) }) + component('card-stack', { items: entries.map(entryCard).join('') });
  }

  // Every heading's entries that the search (and, on Events, the filter) keeps, in order:
  // contacts or leads under the open tab's own ## section; events Upcoming, then Past.
  function keptLists() {
    const mine = contacts ? doc.sections.filter((s) => normalText(s.title) === normalText(listOf().heading)) : doc.sections;
    const lists = mine.map((s) => [s.title, s.entries]).concat(doc.past.length ? [['Past Events', doc.past]] : []);
    return { lists, kept: lists.map(([title, entries]) => [title, sorted(entries.filter((e) => matchesSearch(e) && passes(e)))]) };
  }

  // The cards on this page under their headings, and the pager when there's more than one.
  function listBody() {
    shown = [];
    const { lists, kept } = keptLists();
    const flat = kept.flatMap(([title, entries]) => entries.map((entry) => ({ title, entry })));
    const pages = Math.max(1, Math.ceil(flat.length / PAGE_SIZE));
    pageNo = Math.min(Math.max(1, pageNo), pages);
    const first = (pageNo - 1) * PAGE_SIZE;
    const onPage = flat.slice(first, first + PAGE_SIZE);
    const groups = kept
      .map(([title, entries]) => [title, entries.length, onPage.filter((o) => o.title === title).map((o) => o.entry)])
      .filter(([, , entries]) => entries.length);
    if (!groups.length) {
      const total = lists.reduce((n, [, entries]) => n + entries.length, 0);
      const empty = total ? 'No ' + noun() + 's match.' : contacts ? 'No ' + noun() + 's yet.' : 'Nothing found in ' + doc.location + '.';
      return component('empty-card', { message: empty });
    }
    return groups.map(([title, count, entries]) => section(title, count, entries)).join('') + (pages > 1 ? pagerHtml(pageNo, pages, first, onPage.length, flat.length) : '');
  }

  // Previous and Next, the first and last pages, and the two either side of this one, as on
  // the Inventory pages.
  function pagerHtml(current, pages, first, count, total) {
    const numbers = [...new Set([1, current - 2, current - 1, current, current + 1, current + 2, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
    const links = numbers
      .map((n, i) => (i && n - numbers[i - 1] > 1 ? component('inventory-pager-gap') : '') + component('inventory-pager-page', { page: n, label: String(n), current: n === current }))
      .join('');
    return component('entry-pager', {
      pager: component('inventory-pager', {
        range: first + 1 + '–' + (first + count) + ' of ' + total + ' ' + noun() + 's',
        previous: current > 1 ? current - 1 : '',
        next: current < pages ? current + 1 : '',
        links,
      }),
    });
  }

  function renderList() {
    const start = (contacts ? '' : filterChips()) + component('entry-new', { noun: noun() });
    return start + component('contacts-tools', { value: search, label: sortLabel(), noun: noun(), list: listBody() });
  }

  // Only the list is redrawn, so the search box keeps its focus and caret.
  function drawEntries() {
    const list = contentEl.querySelector('[data-entry-list]');
    if (list) list.innerHTML = listBody();
  }

  contentEl.addEventListener('input', (e) => {
    if (!e.target.matches('[data-contact-search]')) return;
    search = e.target.value;
    pageNo = 1;
    drawEntries();
  });

  // Booking Status is saved as soon as another is chosen.
  contentEl.addEventListener('change', async (e) => {
    const choice = e.target.closest('[data-event-choice]');
    if (!choice) return;
    const entry = shown[Number(choice.closest('[data-entry]').dataset.entry)];
    try {
      const result = await sendEventField(entry, { label: choice.dataset.eventChoice, value: choice.value });
      if (!result.ok) status.toast(result.error || 'Could not save that.');
    } catch (_) {
      status.toast(UNREACHABLE);
    }
  });

  function draw() {
    toggles.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    if (!doc || editing.isOpen()) return;
    if (!doc.file) {
      contentEl.innerHTML = component('empty-card', { message: doc.location + " doesn't exist yet." });
      return;
    }
    changes.cancelChangelog();
    if (view === 'changelog') return changes.drawChangelog(doc, contentEl);
    contentEl.innerHTML = isListView() ? renderList() : view === 'scratchpad' ? documentView.renderScratchpad(doc) : documentView.renderRaw(doc);
  }

  editing.init({ project: () => doc, redraw: draw });

  // A contact or lead goes under its tab's own ## section (added to the file if it's missing).
  // Events can go under any of the file's headings.
  function askForEntry() {
    const choices = doc.sectionNames.map((name) => component('option', { value: name, selected: false, label: name })).join('');
    const pickHeading = !contacts && doc.sectionNames.length > 1;
    formDialog({
      heading: 'New ' + noun(),
      fields: component('text-field', { label: 'Name', name: 'title' }) + (pickHeading ? component('select-field', { label: 'Heading', name: 'section', required: false, options: choices }) : ''),
      submit: 'Add',
      failure: 'Could not add that.',
      send: ({ elements }) =>
        editing.post('api/entry-add', { title: elements.title.value, section: contacts ? sectionName() : (elements.section ? elements.section.value : doc.sectionNames[0]) || '' }),
      done: (_, dialog) => {
        dialog.close();
        return status.refresh();
      },
    });
  }

  async function removeEntry(entry) {
    if (!(await status.confirmDelete(entry.title, 'Delete this ' + noun() + '?'))) return;
    try {
      const result = await editing.post('api/entry-remove', { line: entry.line, title: entry.title });
      if (!result.ok) status.toast(result.error || 'Could not delete that.');
      await status.refresh();
    } catch (_) {
      status.toast(UNREACHABLE);
    }
  }

  async function sendEventField(entry, body) {
    const result = await editing.post('api/event-field', Object.assign({ line: entry.line, title: entry.title }, body));
    if (result.ok) await status.refresh();
    return result;
  }

  // Event Date takes an optional end date, for an event of several days. Both dates left
  // empty clear the field.
  function askForDate(entry, label) {
    const field = entry.fields.find((f) => f.label === label);
    const parts = field && field.valid ? field.value.trim().split(/\s+to\s+/) : [];
    const [start = '', end = ''] = parts;
    const range = label === 'Event Date';
    const input = (name, text, stored) => status.dateInput(name, text, false, stored ? window.PMS.displayDate(stored) : '', stored);
    formDialog({
      heading: label + ': ' + entry.title,
      fields: input('start', range ? 'Start' : 'Date', start) + (range ? input('end', 'End (for more than one day)', end) : ''),
      submit: 'Save',
      failure: 'Could not save that.',
      send: ({ elements }) => sendEventField(entry, { label, start: elements.start.value, end: range ? elements.end.value : '' }),
      done: (_, dialog) => dialog.close(),
    });
  }

  contentEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-add-entry]')) return askForEntry();
    const fold = e.target.closest('[data-entry-collapse]');
    if (fold) {
      const card = fold.closest('[data-entry]');
      const open = card.classList.toggle('is-collapsed') === false;
      fold.setAttribute('aria-expanded', String(open));
      folded.set(shown[Number(card.dataset.entry)].title, open);
      return;
    }
    const sortButton = e.target.closest('[data-contact-sort]');
    if (sortButton) {
      // The next order round: contacts A–Z and Z–A, events by date, A–Z and Z–A.
      sort = SORTS[(SORTS.indexOf(sort) + 1) % SORTS.length];
      pageNo = 1;
      try {
        localStorage.setItem(SORT_KEY, sort);
      } catch (_) {
        /* storage unavailable: the order lasts until the page closes */
      }
      sortButton.textContent = sortLabel();
      return drawEntries();
    }
    const pageButton = e.target.closest('[data-page]');
    if (pageButton) {
      pageNo = Number(pageButton.dataset.page);
      drawEntries();
      const list = contentEl.querySelector('[data-entry-list]');
      if (list) list.scrollIntoView({ block: 'start', behavior: 'smooth' });
      return;
    }
    const chip = e.target.closest('[data-event-filter]');
    if (chip) return setFilter(chip.dataset.eventFilter);
    const dateButton = e.target.closest('[data-event-date]');
    if (dateButton) return askForDate(shown[Number(dateButton.closest('[data-entry]').dataset.entry)], dateButton.dataset.eventDate);
    const remove = e.target.closest('[data-remove-entry]');
    if (remove) removeEntry(shown[Number(remove.closest('[data-entry]').dataset.entry)]);
  });

  // The title `reference` points to. "Pearl" also finds "Pearl (Photos)" if nothing is exact.
  function matchTitle(titles, reference) {
    const wanted = normalText(reference);
    return titles.find((t) => normalText(t) === wanted) || titles.find((t) => normalText(t.replace(/\s*\([^)]*\)\s*$/, '')) === wanted);
  }

  // Opens the entry or Scratchpad block named after the # in the address. A reference with
  // no file name may really be on the other page, so that's tried before giving up.
  function goToTarget() {
    if (!doc || !doc.file || !location.hash) return;
    const reference = hashReference();
    editing.close();

    const entry = matchTitle(doc.sections.flatMap((s) => s.entries).concat(doc.past).map((e) => e.title), reference);
    const block = entry ? null : matchTitle(doc.blocks.map((b) => b.title).filter(Boolean), reference);
    if (entry || block) {
      // An entry opens on the tab of its own section: a lead on Leads.
      const home = entry && doc.sections.find((s) => s.entries.some((e) => e.title === entry));
      const tab = home && Object.keys(LISTS).find((v) => normalText(LISTS[v].heading) === normalText(home.title));
      view = entry ? tab || 'list' : 'scratchpad';
      setViewInAddress(view, 'list');
      highlighted = entry || null;
      // An entry linked to is opened, and shown even if the search or filter would hide it,
      // on whichever page it's on.
      if (entry) {
        folded.set(entry, true);
        if (!matchesSearch({ title: entry })) search = '';
        const linked = doc.sections.flatMap((s) => s.entries).concat(doc.past).find((e) => e.title === entry);
        if (linked && !passes(linked)) filter = 'all';
        const at = keptLists()
          .kept.flatMap(([, entries]) => entries)
          .findIndex((e) => e.title === entry);
        pageNo = at === -1 ? 1 : Math.floor(at / PAGE_SIZE) + 1;
      }
      draw();
      const target = entry
        ? contentEl.querySelector('.is-target')
        : Array.from(contentEl.querySelectorAll('.scratch-title')).find((el) => el.textContent.trim() === block);
      if (!entry && target) documentView.showBlock(target.closest('.scratch-block'));
      if (target) target.scrollIntoView({ block: 'start' });
      return;
    }
    const other = doc.others.find((o) => matchTitle(o.titles, reference));
    if (other) location.replace('networking.html?page=' + other.page + location.hash);
    else status.toast('No heading called "' + reference + '" in ' + doc.location + '.');
  }

  window.addEventListener('hashchange', goToTarget);

  let firstLoad = true;

  function load() {
    return getJson('api/networking?page=' + page)
      .then((data) => {
        window.PMS.setDateFormat(data.dateFormat);
        status.setHeaderOptions([], [], data.dateFormat); // the date fields' placeholder
        if (data.file) status.setStatuses(data.statuses);
        doc = data;
        titleEl.textContent = data.title;
        document.title = data.title + ' · Octapu System';
        const listTab = toggles.find((b) => b.dataset.view === 'list');
        if (listTab) listTab.textContent = data.tab;
        const leadsTab = toggles.find((b) => b.dataset.view === 'leads');
        if (leadsTab) leadsTab.hidden = !contacts;
        draw();
        changes.showConflicts(data);
        if (firstLoad) {
          goToTarget();
          // A Todos link also names the task's line, inside the entry just opened.
          const line = Number(params.get('line'));
          if (line && isListView()) documentView.goToLine(contentEl, line);
        }
        firstLoad = false;
      })
      .catch((err) => {
        contentEl.innerHTML = loadError('this page', err);
      });
  }

  status.onChange(load);
  load();
})();
