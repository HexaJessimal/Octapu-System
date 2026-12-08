// Tentacle page: a tab for the tentacle and each one under it, laid out like a
// project page but with a single Tasks list in place of the milestones.
(function () {
  'use strict';
  const { markdown: md, status, editing, documentView, changes, component, readJson, normalText, hashReference, setViewInAddress, suggestIdFrom, postJson, formDialog } = window.PMS;
  const { progressMeter, fact, titleSpan } = documentView;

  const DEFAULT_VIEW = 'overview';
  const params = new URLSearchParams(location.search);
  let view = changes.viewNames(['scratchpad', 'raw']).includes(params.get('view')) ? params.get('view') : DEFAULT_VIEW;

  const contentEl = document.getElementById('content');
  const titleEl = document.getElementById('page-title');
  const tabsEl = document.getElementById('org-tabs');
  const toggles = Array.from(document.querySelectorAll('[data-view]'));
  // The Timeline shows the open tab's own projects. timeline.js reads this when it loads.
  const timelineEl = document.getElementById('timeline');
  const timelineHolder = document.getElementById('timeline-holder');
  timelineEl.dataset.tentacle = params.get('tab') || params.get('id') || '';

  let org = null;

  function tabHref(id) {
    const query = new URLSearchParams({ id: org.root });
    if (id !== org.root) query.set('tab', id);
    if (view !== DEFAULT_VIEW) query.set('view', view);
    return 'tentacle.html?' + query.toString();
  }

  // Levels below this share one colour.
  const DEEPEST_LEVEL = 2;
  const levelName = (level) => (level > DEEPEST_LEVEL ? 'deep' : String(level));

  // The open tab's tentacle and those above it, top-level first.
  function openPath() {
    const byId = new Map(org.tabs.map((t) => [t.id, t]));
    const chain = [];
    for (let t = byId.get(org.id); t && !chain.includes(t.id); t = byId.get(t.parent)) chain.unshift(t.id);
    return chain;
  }

  // A row for the top-level tentacle, then a row below each tentacle on the open path for
  // those under it. Tabs on the path are underlined faintly, and the open one fully. The top
  // row's plus adds a top-level tentacle. The last row is always the open tab's own (even with
  // nothing in it yet), and its plus adds a tentacle under the open tab.
  function drawTabs() {
    const path = openPath();
    const tab = (t) => component('org-tab', { href: tabHref(t.id), current: t.id === org.id, onPath: t.id !== org.id && path.includes(t.id), name: t.name, level: levelName(t.level) });
    const below = path.map((id) => org.tabs.filter((t) => t.parent === id));
    const rows = below.filter((row, i) => row.length || i === below.length - 1);
    tabsEl.innerHTML =
      component('org-tab-row', { tabs: org.tabs.filter((t) => t.level === 0).map(tab).join(''), add: component('org-tab-add', { parent: '', label: 'New top-level tentacle' }) }) +
      rows.map((row, i) => component('org-tab-row', { tabs: row.map(tab).join(''), add: i === rows.length - 1 ? component('org-tab-add', { parent: org.id, label: 'New tentacle under ' + org.name }) : '' })).join('');
  }

  // A tentacle's page, from its top-level tentacle's ID and its own.
  const pageOf = (root, id) => 'tentacle.html?id=' + encodeURIComponent(root) + (id && id !== root ? '&tab=' + encodeURIComponent(id) : '');

  function setView(next) {
    editing.close();
    view = next;
    setViewInAddress(view, DEFAULT_VIEW);
    drawTabs();
    draw();
  }

  toggles.forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

  function renderSummary() {
    const meta = md.parseMeta(org.content);
    const tasks = documentView.taskRows(org);
    const done = tasks.filter((t) => t.mark === 'x').length;
    const created = meta.fields['date created'] || meta.fields.created;
    const known = ['leader', 'date created', 'created', 'date reviewed', 'date closed', 'flagged for review', 'task list'];
    return component('summary-card', {
      corner: documentView.folderButton(org),
      title: org.title ? titleSpan(org, true) : window.PMS.escapeHtml(org.name),
      facts:
        (org.leader ? fact('Leader', status.leaderControl(org), 'fact-full') : '') +
        fact('Created', created ? md.inline(created) : '') +
        fact('Reviewed', status.reviewedValue(org)) +
        fact('Incomplete tasks', String(tasks.length - done)) +
        fact('Parent', org.parentId ? component('link', { href: tabHref(org.parentId), label: org.parentName }) : 'None (top level)') +
        fact('ID', component('tentacle-id', { id: org.id })) +
        meta.order.filter((key) => !known.includes(key.toLowerCase())).map((key) => fact(key, md.inline(meta.fields[key.toLowerCase()]))).join(''),
      grid: false,
      quarters: true,
      footer: progressMeter(done, tasks.length),
    });
  }

  function renderRaw() {
    return documentView.renderRaw(org, documentView.headerOptions(org, () => titleSpan(org, false)));
  }

  function draw() {
    toggles.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    if (!org || editing.isOpen()) return;
    if (!org.file) {
      contentEl.innerHTML = component('error-card', { message: 'This tentacle has no markdown file yet. It belongs at ' + org.location });
      return;
    }
    changes.cancelChangelog();
    if (view === 'changelog') return changes.drawChangelog(org, contentEl, documentView.fileTabs(org));
    // The Timeline is put back in its hidden holder first, so the redraw doesn't remove it.
    timelineHolder.append(timelineEl);
    contentEl.innerHTML =
      documentView.fileTabs(org) +
      (view === 'overview' ? renderSummary() + component('tentacle-timeline') + documentView.renderTaskLists(org) : view === 'scratchpad' ? documentView.renderScratchpad(org) : renderRaw());
    const slot = contentEl.querySelector('[data-timeline-slot]');
    if (slot) {
      slot.replaceWith(timelineEl);
      window.dispatchEvent(new Event('resize')); // it sizes its months to the room it now has
    }
  }

  editing.init({ project: () => org, redraw: draw });

  // A new tentacle goes under `parent` ('' for a new top-level tentacle), unless another is chosen.
  function askForTentacle(parent) {
    const parents = [component('option', { value: '', label: 'None (top level)', selected: !parent })]
      .concat(org.tabs.map((t) => component('option', { value: t.id, label: t.name, selected: t.id === parent })))
      .join('');
    const form = formDialog({
      heading: parent ? 'New tentacle' : 'New top-level tentacle',
      fields:
        component('text-field', { label: 'Name', name: 'name' }) +
        component('text-field', { label: 'ID', name: 'id' }) +
        component('select-field', { label: 'Under', name: 'parent', required: false, options: parents }),
      submit: 'Create',
      failure: 'Could not create the tentacle.',
      send: ({ elements }) => postJson('api/tentacles', { parent: elements.parent.value, name: elements.name.value, id: elements.id.value }),
      done: (result) => {
        location.href = pageOf(result.body.root, result.body.id);
      },
    });
    suggestIdFrom(form.elements.name, form.elements.id);
  }

  tabsEl.addEventListener('click', (e) => {
    const add = e.target.closest('[data-new-tentacle]');
    if (add) askForTentacle(add.dataset.newTentacle);
  });

  // ---------- renaming and archiving ----------

  // The name and ID change separately. Changing either updates everything that names it.
  async function askToRename() {
    if (!(await status.syncCheck())) return;
    const form = formDialog({
      heading: 'Rename ' + org.name,
      fields: component('text-field', { label: 'Name', name: 'name' }) + component('text-field', { label: 'ID', name: 'id' }) + component('tentacle-rename-note'),
      submit: 'Save',
      failure: 'Could not rename the tentacle.',
      send: ({ elements }) => postJson('api/tentacle-rename', { id: org.id, name: elements.name.value, newId: elements.id.value }),
      done: (result) => {
        location.href = pageOf(result.body.root, result.body.id);
      },
    });
    form.elements.name.value = org.name;
    form.elements.id.value = org.id;
  }

  // Its row leaves Tentacles.csv and its folder moves into _Tentacles/_Archive. Its projects are
  // then listed on Compatibility, to move to another tentacle or archive.
  async function archiveTentacle() {
    if (!(await status.syncCheck())) return;
    const note = 'Its row is taken out of Tentacles.csv and its folder is moved to _Tentacles/_Archive, so the dashboard no longer shows it. Any projects named with ' + org.id + ' are listed on Compatibility, to move to another tentacle or archive.';
    if (!(await status.confirmDelete(note, 'Archive ' + org.name + '?', 'Archive'))) return;
    try {
      const result = await postJson('api/tentacle-archive', { id: org.id });
      if (!result.ok) return status.toast(result.error || 'Could not archive the tentacle.');
      const { projects } = result.body;
      // Straight to the projects left without a tentacle, or else to its parent or the Dashboard.
      location.href = projects ? 'compatibility.html?type=projects' : org.parentId ? pageOf(org.root, org.parentId) : './';
    } catch (_) {
      status.toast(window.PMS.UNREACHABLE);
    }
  }

  document.getElementById('rename-tentacle').addEventListener('click', askToRename);
  document.getElementById('archive-tentacle').addEventListener('click', archiveTentacle);

  function showError(title, message) {
    titleEl.textContent = title;
    contentEl.innerHTML = component('error-card', { message });
  }

  // True if this Scratchpad block is titled `wanted`, or has it as a heading inside.
  function blockHasHeading(block, wanted) {
    if (block.title !== null && normalText(block.title) === wanted) return true;
    return block.body.split('\n').some((line) => {
      const heading = line.match(/^#{3,6}\s+(.*?)\s*#*\s*$/);
      return heading && normalText(heading[1]) === wanted;
    });
  }

  // Opens the section named after the # in the address: task lists are on the Overview, and
  // any other heading is on the Scratchpad.
  function goToTarget() {
    if (!org || !org.file || !location.hash) return;
    const reference = hashReference();
    editing.close();
    const wanted = normalText(reference);
    const list = org.taskLists.findIndex((l) => normalText(l.name) === wanted);
    const index = list !== -1 ? -1 : org.blocks.findIndex((b) => blockHasHeading(b, wanted));
    if (list === -1 && index === -1) {
      status.toast('No heading called "' + reference + '" in ' + org.name + '.');
      return;
    }
    view = list !== -1 ? 'overview' : 'scratchpad';
    drawTabs();
    draw();
    const target = list !== -1 ? contentEl.querySelector('#task-list-' + list) : contentEl.querySelectorAll('.scratch-block')[index];
    if (list === -1) documentView.showBlock(target);
    if (target) {
      target.classList.add('is-target');
      target.scrollIntoView({ block: 'start' });
    }
  }

  window.addEventListener('hashchange', goToTarget);

  let firstLoad = true;

  // A link in the Todos sidebar names a line, which can be in any of the views.
  function goToTask() {
    const line = Number(params.get('line'));
    if (line) documentView.goToLineInViews(contentEl, line, () => view, setView);
  }

  function load() {
    const query = new URLSearchParams({ id: params.get('id') || '' });
    ['tab', 'file'].forEach((key) => {
      if (params.get(key)) query.set(key, params.get(key));
    });
    return readJson('api/tentacle?' + query.toString())
      .then(({ ok, data }) => {
        if (!ok) return showError('Tentacle not found', data.error || 'Could not load this tentacle.');
        window.PMS.setDateFormat(data.dateFormat);
        if (data.file) {
          status.setStatuses(data.statuses);
          status.setHeaderOptions(data.tentacles, data.leaders, data.dateFormat, []);
        }
        org = data;
        document.getElementById('rename-tentacle').hidden = false;
        document.getElementById('archive-tentacle').hidden = false;
        titleEl.textContent = data.name;
        document.title = data.name + ' · Octapu System';
        drawTabs();
        draw();
        changes.showConflicts(data);
        if (firstLoad) {
          goToTarget();
          goToTask();
        }
        firstLoad = false;
      })
      .catch((err) => showError('Tentacle not found', err.message));
  }

  status.onChange(load);
  load();
})();
