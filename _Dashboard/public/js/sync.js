// The Sync page: the connection to this computer's Syncthing, every conflict copy in the data
// folder, and every file's earlier versions.
(function () {
  'use strict';
  const { component, getJson, postJson, loadError, showFormError, setDateFormat, UNREACHABLE, status, changes } = window.PMS;

  const contentEl = document.getElementById('content');
  const FILES_SHOWN = 30;
  let files = [];

  // The files whose path has every word typed, most recently changed first.
  function drawFiles() {
    const words = contentEl.querySelector('[data-file-search]').value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = files.filter((f) => words.every((w) => f.path.toLowerCase().includes(w)));
    const rest = found.length - FILES_SHOWN;
    contentEl.querySelector('[data-file-list]').innerHTML =
      found.slice(0, FILES_SHOWN).map((f) => component('sync-file', { path: f.path, missing: f.missing, when: changes.when(f.changed) })).join('') +
      (found.length ? '' : component('empty-text', { message: 'No files found.' })) +
      (rest > 0 ? component('empty-text', { message: 'and ' + rest + ' more. Search to find one.' }) : '');
  }

  async function load() {
    try {
      const [sync, history] = await Promise.all([getJson('api/sync'), getJson('api/file-history')]);
      const search = contentEl.querySelector('[data-file-search]');
      const typed = search ? search.value : '';
      setDateFormat(sync.dateFormat);
      files = history.files;
      const { syncthing, conflicts } = sync;
      contentEl.innerHTML = component('sync-page', Object.assign({}, syncthing, {
        light: syncthing.connected ? component('sync-light', syncthing) : '',
        conflicts: conflicts.length ? conflicts.map(changes.conflictCard).join('') : component('empty-card', { message: 'No conflicts.' }),
      }));
      contentEl.querySelector('[data-file-search]').value = typed;
      drawFiles();
    } catch (err) {
      contentEl.innerHTML = loadError('the Sync page', err);
    }
  }

  async function saveSyncthing(body) {
    const error = contentEl.querySelector('#syncthing-form .form-error');
    error.hidden = true;
    try {
      const result = await postJson('api/syncthing', body);
      if (!result.ok) return showFormError(error, result.error || 'Could not connect to Syncthing.');
      status.refresh(); // the menu's light, and this page
    } catch (_) {
      showFormError(error, UNREACHABLE);
    }
  }

  contentEl.addEventListener('submit', (e) => {
    e.preventDefault();
    const { url, key } = e.target.elements;
    saveSyncthing({ url: url.value, key: key.value });
  });

  contentEl.addEventListener('click', async (e) => {
    if (e.target.closest('[data-forget]')) return saveSyncthing({ forget: true });
    const button = e.target.closest('[data-conflict-action]');
    if (button && (await changes.settle(button, 'api/sync-conflict'))) status.refresh();
  });

  contentEl.addEventListener('input', (e) => {
    if (e.target.matches('[data-file-search]')) drawFiles();
  });

  // A file's versions are fetched when it's opened. Toggle events don't bubble, so listen
  // during capture.
  contentEl.addEventListener(
    'toggle',
    (e) => {
      if (!e.target.matches('[data-file]') || !e.target.open) return;
      changes.showHistory(e.target.querySelector('[data-file-body]'), '?path=' + encodeURIComponent(e.target.dataset.file), status.refresh);
    },
    true
  );

  status.onChange(load);
  load();
})();
