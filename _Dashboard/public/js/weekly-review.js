// Review: the agenda, done items since the last review, and the form that logs the wins.
(function () {
  'use strict';
  const { parseFolder, displayDate, setDateFormat, markdown: md, status, component, element, getJson, postJson, loadError, showFormError, UNREACHABLE, tentacleHref, openDialog } = window.PMS;

  const contentEl = document.getElementById('content');
  let groups = [];

  // What each clickable row opens, indexed by its data-row: { href, name, mark } opens the
  // review overlay, where `mark` is the [url, body] its Mark as reviewed button sends, or null
  // for only a Close button. { href, link: true } just goes to the page.
  let rows = [];
  const addRow = (row) => {
    rows.push(row);
    return String(rows.length - 1); // a string, so the first row's 0 still counts in templates
  };

  const pageOf = (entry) => (entry.root ? tentacleHref(entry.root, entry.id) : 'project.html?folder=' + encodeURIComponent(entry.folder));

  const nameOf = (entry) => (entry.root ? entry.name : parseFolder(entry.folder).title);
  const detailOf = (entry) => (entry.root ? entry.parentName || '' : parseFolder(entry.folder).tentacle);
  // A project or tentacle: reviewing it sets its file's Date Reviewed.
  const entryRow = (entry) => addRow({ href: pageOf(entry), name: nameOf(entry), mark: ['api/mark-reviewed', { folder: entry.folder, file: entry.file }] });

  // `kind` matches the colour of this list's number beside Review in the menu.
  function reviewBox(heading, entries, kind) {
    const items = entries.map((entry) => component('review-entry', { href: pageOf(entry), index: entryRow(entry), name: nameOf(entry), detail: detailOf(entry) }));
    return component('review-queue-box', {
      kind,
      heading,
      count: entries.length,
      body: items.length ? component('review-items', { items: items.join('') }) : component('no-tasks', { message: 'Nothing to review.' }),
    });
  }

  const reviewBoxes = (data) => reviewBox('Projects to review', data.projects, 'projects') + reviewBox('Tentacles to review', data.tentacles, 'tentacles');

  // Tasks with a WAITING type status, in yellow like their status, each with its status
  // control and menu as in the Todos sidebar. A task isn't reviewed as such, so its overlay
  // only has Close: it's moved on with its status.
  function waitingBox(items) {
    const list = items.map((item) => {
      const { label, href } = status.itemLink(item);
      return component('todo-item', {
        row: addRow({ href, name: label, mark: null }),
        ticked: false,
        checkbox: item.mark === null ? '' : status.checkbox(item),
        control: status.control(item),
        menu: status.rowMenu(item),
        href,
        location: item.file + ', line ' + item.line,
        label,
        text: item.text ? md.inline(item.text) : '',
        dates: item.dates.map((d) => component('todo-date', { kind: d.kind, value: window.PMS.displayDates(d.value) })).join(''),
      });
    });
    return component('review-queue-box', {
      kind: 'waiting',
      heading: 'Waiting tasks',
      count: items.length,
      body: list.length ? component('review-items', { items: list.join('') }) : component('no-tasks', { message: 'No tasks waiting.' }),
    });
  }

  // A milestone, block, event, contact or idea with its own review lines. Reviewing it sets
  // its own Date Reviewed and takes its flag away.
  const sectionMark = (s) => ['api/section-reviewed', { folder: s.folder, file: s.file, line: s.line, title: s.title }];

  // Sections flagged for review, in their own yellow box while there are any.
  function sectionsBox(list) {
    if (!list.length) return '';
    const items = list.map((s) =>
      component('review-section-entry', { href: s.href, title: s.title, kind: s.kind, source: s.source || '', index: addRow({ href: s.href, name: s.title, mark: sectionMark(s) }) })
    );
    return component('review-queue-box', { kind: 'sections', heading: 'Flagged sections', count: list.length, body: component('review-items', { items: items.join('') }) });
  }

  // The yellow boxes come first, then the projects and tentacles to review. The rows are
  // numbered afresh here, as the agenda is always drawn straight after.
  function queueHtml(data) {
    rows = [];
    return waitingBox(data.waiting) + sectionsBox(data.sections || []) + reviewBoxes(data.toReview);
  }

  // ---------- the agenda (AgendaItems.csv) ----------

  const agendaCheck = (row) => component('agenda-check', { index: row.index, item: row.item, checked: row.checked });

  // A project or tentacle on a rule card. Reviewed since the last logged review shows as done.
  const reviewedText = (date) => (date ? 'Reviewed ' + displayDate(date) : 'Not reviewed yet');

  function agendaEntry(entry) {
    return component('agenda-entry', {
      href: pageOf(entry),
      index: entryRow(entry),
      name: nameOf(entry),
      done: entry.done,
      meta: [detailOf(entry), reviewedText(entry.reviewed)].filter(Boolean).join(' · '),
    });
  }

  // A page to look at, with its date or a note. An event can be marked reviewed in the
  // overlay, a catalog only looked at there, and the Incubator and Dashboard are just opened.
  function agendaLink(link) {
    const date = link.date ? displayDate(link.date) + (link.end && link.end !== link.date ? ' to ' + displayDate(link.end) : '') : '';
    let row = { href: link.href, link: true };
    if (link.review) row = { href: link.href, name: link.label, mark: ['api/section-reviewed', link.review] };
    else if (link.overlay) row = { href: link.href, name: link.label, mark: null };
    const meta = [date || link.meta || '', link.review ? reviewedText(link.reviewed) : ''].filter(Boolean).join(' · ');
    return component('agenda-link', { href: link.href, label: link.label, meta, done: link.done, index: addRow(row) });
  }

  // The number shows how many have been reviewed, or how many links there are.
  function agendaCard(card) {
    const items = card.entries.map(agendaEntry).concat(card.links.map(agendaLink));
    let body = component('no-tasks', { message: card.error || 'Nothing to review.' });
    if (!card.error && items.length) body = component('review-items', { items: items.join('') });
    const reviewable = card.entries.concat(card.links.filter((link) => link.review));
    const done = reviewable.filter((e) => e.done).length;
    const count = card.error ? '' : reviewable.length ? done + '/' + reviewable.length : String(card.links.length);
    return component('agenda-card', { check: agendaCheck(card), checked: card.checked, title: card.title, count, body });
  }

  // Text items share one card. They're markdown, so [[LABEL]] links work as anywhere else.
  function agendaText(rows) {
    if (!rows.length) return '';
    const items = rows.map((row) => component('agenda-text-item', { check: agendaCheck(row), checked: row.checked, text: md.inline(row.item) })).join('');
    return component('agenda-card', { check: '', checked: false, title: 'Additional Agenda Items', count: '', body: component('review-items', { items }) });
  }

  // Must follow reviewBoxes, as the rule cards' rows carry on its data-review numbering.
  const agendaHtml = (agenda) => agenda.cards.map(agendaCard).join('') + agendaText(agenda.text);

  // Redraws only the boxes and the agenda, so wins being typed below aren't lost.
  function refreshReviewBoxes() {
    return getJson('api/weekly-review')
      .then((data) => {
        const queue = contentEl.querySelector('#review-queue');
        const agenda = contentEl.querySelector('#agenda');
        if (queue) queue.innerHTML = queueHtml(data);
        if (agenda) {
          agenda.innerHTML = agendaHtml(data.agenda);
          agenda.hidden = !agenda.innerHTML;
        }
      })
      .catch(() => {});
  }

  async function toggleAgenda(box) {
    try {
      const checked = box.getAttribute('aria-checked') !== 'true';
      const result = await postJson('api/agenda-check', { index: Number(box.dataset.agendaCheck), item: box.dataset.item, checked });
      if (!result.ok) status.toast(result.error || 'Could not tick that.');
    } catch (_) {
      status.toast(UNREACHABLE);
    }
    refreshReviewBoxes();
  }

  // A row's page in an overlay, so it can be looked at and edited without leaving the review.
  function openOverlay({ href, name, mark }) {
    const dialog = element('review-overlay', { href, name, mark: Boolean(mark) });
    const error = dialog.querySelector('.form-error');
    if (mark) {
      dialog.querySelector('[data-mark]').addEventListener('click', async () => {
        error.hidden = true;
        try {
          const result = await postJson(mark[0], mark[1]);
          if (result.ok) dialog.close();
          else showFormError(error, result.error || 'Could not mark that as reviewed.');
        } catch (_) {
          showFormError(error, UNREACHABLE);
        }
      });
    }
    // Anything may have been edited in the overlay, so the rest of the page catches up.
    dialog.addEventListener('close', () => {
      refreshReviewBoxes();
      status.refresh();
    });
    openDialog(dialog);
  }

  // Done items outlined by the latest focus, in the Todos sidebar's colours.
  const FOCUS_NOTES = {
    milestone: 'Named in the latest focus',
    project: 'Its project is in the latest focus',
  };

  function itemRow(item) {
    const tint = FOCUS_NOTES[item.highlight] ? item.highlight : null;
    return component('review-done-item', {
      text: md.inline(item.text),
      project: item.source || parseFolder(item.folder).title,
      closed: item.closed ? displayDate(item.closed) : '',
      tint,
      note: tint ? FOCUS_NOTES[tint] : '',
    });
  }

  function box(group, index) {
    return component('review-done-box', { index, status: group.status, count: group.items.length, items: group.items.map(itemRow).join('') });
  }

  function render(data) {
    setDateFormat(data.dateFormat);
    groups = data.groups;
    const since = data.lastReview ? 'Done since the last review on ' + displayDate(data.lastReview) + '.' : 'No reviews logged yet, so this is everything done so far.';
    const count = data.totalDone + (data.totalDone === 1 ? ' done item' : ' done items');
    status.setStatuses(data.statuses);
    const queue = queueHtml(data);
    const agenda = agendaHtml(data.agenda);
    contentEl.innerHTML = component('review-page', {
      queue,
      agenda,
      hideAgenda: !agenda,
      since,
      done: groups.length ? component('card-stack', { items: groups.map(box).join('') }) : component('empty-card', { message: 'Nothing done since the last review.' }),
      count,
      archiveTo: data.archiveTo,
    });
  }

  // A click on a row's own controls (status, menu, tick box) does their job instead, and a
  // link in a task's text still goes where it points.
  const CONTROLS = 'button, input, select, textarea, [role="checkbox"], [role="menu"], details, .status-control';
  const isOwnLink = (anchor, row) => anchor.parentElement === row || anchor.classList.contains('todo-project');

  contentEl.addEventListener('click', (e) => {
    const check = e.target.closest('[data-agenda-check]');
    if (check) return toggleAgenda(check);
    // An Additional Agenda Item ticks wherever its row is clicked.
    const textRow = e.target.closest('.agenda-text');
    if (textRow && !e.target.closest('a')) {
      const box = textRow.querySelector('[data-agenda-check]');
      if (box) toggleAgenda(box);
      return;
    }
    const rowEl = e.target.closest('[data-row]');
    const anchor = e.target.closest('a');
    if (rowEl && !e.target.closest(CONTROLS) && (!anchor || isOwnLink(anchor, rowEl))) {
      if (anchor && (e.ctrlKey || e.metaKey || e.shiftKey)) return; // opening it in a new tab still works
      e.preventDefault();
      const row = rows[Number(rowEl.dataset.row)];
      if (row.link) location.href = row.href;
      else openOverlay(row);
      return;
    }
    const button = e.target.closest('[data-add-wins]');
    if (!button) return;
    const index = Number(button.dataset.addWins);
    const field = contentEl.querySelector('[name="wins"]');
    const bullets = groups[index].items.map((item) => '- ' + item.text).join('\n');
    field.value = field.value.trim() ? field.value.replace(/\s+$/, '') + '\n' + bullets : bullets;
    contentEl.querySelector('[data-box="' + index + '"]').remove();
  });

  contentEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const error = form.querySelector('.form-error');
    error.hidden = true;
    if (!(await status.syncCheck())) return;
    try {
      const result = await postJson('api/weekly-review', { wins: form.elements.wins.value });
      if (!result.ok) return showFormError(error, result.error || 'Could not log the review.');
      await load();
      const moved = result.body.taskArchived;
      status.toast('Review logged. ' + result.body.archived + ' items moved to ' + result.body.archivedTo + '.' + (moved ? ' ' + moved + (moved === 1 ? ' archived task' : ' archived tasks') + ' moved to the Task Archive.' : ''));
      status.refresh();
    } catch (_) {
      showFormError(error, UNREACHABLE);
    }
  });

  function load() {
    return getJson('api/weekly-review')
      .then(render)
      .catch((err) => {
        contentEl.innerHTML = loadError('the review', err);
      });
  }

  // A status changed here or in the sidebar can move a task in or out of the waiting box.
  status.onChange(refreshReviewBoxes);
  load();
})();
