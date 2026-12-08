// Syncthing conflict warnings, the Changelog view and a file's earlier versions, shared by the
// document pages and the Sync page. Each document page calls showConflicts after loading its
// file, and drawChangelog when its Changelog view is open.
(function (global) {
  'use strict';
  const { component, getJson, postJson, displayDate, loadError, status, UNREACHABLE } = global.PMS;

  const MARKS = { add: '+', remove: '−', from: '~', to: '~' };
  const LABELS = { add: 'Added', remove: 'Removed', from: 'Changed from', to: 'Changed to' };
  const MULTI_USER = Boolean(global.PMS_MULTI_USER);
  const query = (doc) => '?folder=' + encodeURIComponent(doc.folder) + '&file=' + encodeURIComponent(doc.file);

  const diffLine = ({ kind, line, text }) => component('diff-line', { kind, line, text, mark: MARKS[kind], label: LABELS[kind] });

  function diffLines(lines, more) {
    if (!lines.length && !more) return '';
    const extra = more ? component('diff-more', { text: '… and ' + more + ' more lines' }) : '';
    return component('diff-lines', { lines: lines.map(diffLine).join('') + extra });
  }

  // A conflict's hunks as lines: removed lines are only in this file, added ones only in the copy.
  function hunkLines(hunks) {
    const lines = [];
    hunks.forEach((h) => {
      const changed = h.type === 'change';
      h.removed.forEach((text, k) => lines.push({ kind: changed ? 'from' : 'remove', line: h.oldLine + k, text }));
      h.added.forEach((text, k) => lines.push({ kind: changed ? 'to' : 'add', line: h.newLine + k, text }));
    });
    return lines;
  }

  // ---------- Syncthing conflicts ----------

  const conflictsEl = document.getElementById('conflicts');
  let conflictDoc = null;

  const conflictCard = (c) =>
    component('conflict-warning', Object.assign({}, c, { when: displayDate(c.when.slice(0, 10)) + c.when.slice(10, 16), diff: diffLines(hunkLines(c.hunks)) }));

  // Asks, then settles it. True if it went ahead.
  async function settle(button, url, body) {
    const { conflict, path } = button.closest('[data-conflict]').dataset;
    const action = button.dataset.conflictAction;
    const heading = action === 'keep' ? 'Delete the conflict copy?' : 'Use the conflict copy?';
    if (!(await status.confirmDelete('Both versions stay in this computer’s history for 90 days.', heading, action === 'keep' ? 'Delete the copy' : 'Use this version', 'Cancel'))) return false;
    try {
      const result = await postJson(url, Object.assign({ action }, body || { path }, body ? { name: conflict } : {}));
      if (!result.ok) status.toast(result.error || 'Could not settle that conflict.');
    } catch (_) {
      status.toast(UNREACHABLE);
    }
    return true;
  }

  function showConflicts(doc) {
    if (!conflictsEl || !global.PMS_SYNC_CONFLICTS) return;
    conflictDoc = doc && doc.file ? doc : null;
    if (!conflictDoc) {
      conflictsEl.innerHTML = '';
      return;
    }
    getJson('api/conflicts' + query(conflictDoc))
      .then((data) => {
        conflictsEl.innerHTML = data.conflicts.map(conflictCard).join('');
      })
      .catch(() => {
        conflictsEl.innerHTML = ''; // the page still works without the warning
      });
  }

  if (conflictsEl) {
    conflictsEl.addEventListener('click', async (e) => {
      const button = e.target.closest('[data-conflict-action]');
      if (!button || !conflictDoc) return;
      // The page reloads its file, then asks again for conflicts.
      if (await settle(button, 'api/conflict', { folder: conflictDoc.folder, file: conflictDoc.file })) status.refresh();
    });
  }

  // ---------- earlier versions ----------

  const VERSIONS_SHOWN = 5;
  // Where a version came from. Octapu can't tell Syncthing's changes from another app's.
  const cameFrom = (v) => (v.by === 'conflict' ? 'Conflict copy' : v.by === 'outside' ? 'Another app or device' : v.user || 'Octapu');

  // Draws a file's versions into `el`. `query` names the file, by path or by document, and
  // `onRestored` runs once one has been put back.
  async function showHistory(el, query, onRestored) {
    let data;
    try {
      data = await getJson('api/file-history' + query);
    } catch (_) {
      el.innerHTML = component('empty-text', { message: 'No earlier versions are kept yet.' });
      return;
    }
    let shown = VERSIONS_SHOWN;
    const row = (v, i) => component('file-version', { hash: v.hash, when: when(v.time), by: cameFrom(v), current: i === 0 && v.hash === data.current });
    const draw = () => {
      el.innerHTML = component('file-history', { path: data.path, versions: data.versions.slice(0, shown).map(row).join(''), more: Math.max(0, data.versions.length - shown) || '' });
      el.querySelector('.file-history').addEventListener('toggle', open, true); // toggle doesn't bubble
      el.querySelector('.file-history').addEventListener('click', click);
    };
    async function open(e) {
      const version = e.target.closest('[data-version]');
      const body = version.querySelector('[data-version-body]');
      if (!version.open || body.innerHTML) return;
      const hash = version.dataset.version;
      try {
        const { hunks } = await getJson('api/file-history?path=' + encodeURIComponent(data.path) + '&hash=' + hash);
        body.innerHTML = component('file-version-body', { diff: diffLines(hunkLines(hunks)), restorable: hash !== data.current });
      } catch (err) {
        body.innerHTML = loadError('that version', err);
      }
    }
    async function click(e) {
      if (e.target.closest('[data-more-versions]')) {
        shown = data.versions.length;
        return draw();
      }
      if (!e.target.closest('[data-restore]')) return;
      const hash = e.target.closest('[data-version]').dataset.version;
      if (!(await status.confirmDelete('The version it replaces is kept too.', 'Restore this version of ' + data.path + '?', 'Restore', 'Cancel'))) return;
      try {
        const result = await postJson('api/history-restore', { path: data.path, hash, current: data.current });
        status.toast(result.ok ? 'Version restored.' : result.error || 'Could not restore that version.');
        onRestored();
      } catch (_) {
        status.toast(UNREACHABLE);
      }
    }
    draw();
  }

  // ---------- Changelog ----------

  // Every document has its earlier versions here. The log of who changed what is below them in
  // multi-user mode.
  document.querySelectorAll('[data-view="changelog"]').forEach((b) => {
    b.hidden = false;
  });

  // The page's own views that can be named in the address, plus Changelog.
  const viewNames = (names) => names.concat('changelog');

  function when(iso) {
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return displayDate(d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  let drawn = 0; // so a slow reply can't fill a view that has since changed

  // Fetched each time, so changes made a moment ago are included.
  function drawChangelog(doc, el, before) {
    const ticket = ++drawn;
    el.innerHTML = (before || '') + component('empty-card', { message: 'Loading the changelog…' });
    getJson('api/changelog' + query(doc))
      .then((data) => {
        if (ticket !== drawn) return;
        const entries = data.entries.map((entry) =>
          component('changelog-entry', { user: entry.user, device: entry.device, when: when(entry.time), diff: diffLines(entry.lines, entry.more) })
        );
        const log =
          component('changelog-intro', { file: doc.file, days: data.days }) +
          (entries.length ? component('card-stack', { items: entries.join('') }) : component('empty-card', { message: 'No changes logged in this period.' }));
        el.innerHTML = (before || '') + component('document-history') + (MULTI_USER ? log : '');
        showHistory(el.querySelector('[data-document-history]'), query(doc), status.refresh);
      })
      .catch((err) => {
        if (ticket === drawn) el.innerHTML = (before || '') + loadError('the changelog', err);
      });
  }

  // Any other drawing of the page cancels a changelog still loading.
  const cancelChangelog = () => drawn++;

  global.PMS.changes = { conflictCard, settle, showHistory, when, showConflicts, viewNames, drawChangelog, cancelChangelog };
})(window);
