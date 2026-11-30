// The About page: the version and where the data is kept. In the installed app the data folder
// can be changed here: the app saves it, starts again on it, and this page waits, then reloads.
(function () {
  'use strict';
  const { component, getJson, postJson, loadError, showFormError, UNREACHABLE } = window.PMS;

  const contentEl = document.getElementById('content');

  function render(info) {
    const fact = (label, value) => component('fact', { label, value: window.PMS.escapeHtml(value) });
    contentEl.innerHTML = component('about-page', {
      facts: fact('Version', info.version) + fact('Data folder', info.data) + fact('Running as', info.installed ? 'The installed app' : 'node _Dashboard/server.js'),
      installed: info.installed,
      folder: info.data,
    });
  }

  // The app comes back on the new folder a moment after it stops: then open the Dashboard.
  async function waitFor(folder) {
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 500));
      try {
        const info = await getJson('api/version');
        if (info.data === folder) return location.assign('./');
      } catch (_) {
        // Still restarting.
      }
    }
    contentEl.innerHTML = loadError('Octapu System', new Error('It is taking a long time to start. Try reloading this page.'));
  }

  contentEl.addEventListener('submit', async (e) => {
    const form = e.target.closest('#about-folder-form');
    if (!form) return;
    e.preventDefault();
    const error = form.querySelector('.form-error');
    try {
      const result = await postJson('api/data-folder', { folder: form.elements.folder.value });
      if (!result.ok) return showFormError(error, result.error || 'That folder can’t be used.');
      contentEl.innerHTML = component('about-moving', { folder: result.body.folder });
      waitFor(result.body.folder);
    } catch (_) {
      showFormError(error, UNREACHABLE);
    }
  });

  getJson('api/version')
    .then(render)
    .catch((err) => {
      contentEl.innerHTML = loadError('the version', err);
    });
})();
