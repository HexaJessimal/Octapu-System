// The About page: the version, where the data is kept, and the release notes. In the installed
// app the data folder can be changed here: the app saves it, starts again on it, and this page
// waits, then reloads.
(function () {
  'use strict';
  const { component, getJson, postJson, loadError, showFormError, UNREACHABLE, markdown: md, setDateFormat } = window.PMS;

  const contentEl = document.getElementById('content');

  function render(info, notes) {
    const fact = (label, value) => component('fact', { label, value: window.PMS.escapeHtml(value) });
    contentEl.innerHTML =
      component('about-page', {
        facts: fact('Version', info.version) + fact('Data folder', info.data) + fact('Running as', info.installed ? 'The installed app' : 'node _Dashboard/server.js'),
        installed: info.installed,
        folder: info.data,
      }) + releaseNotes(notes, info.version);
  }

  // CHANGELOG.md as one folding section per `## version`, newest first. The running version's
  // is open (or the newest, if it isn't listed); the file's own `#` title is the card's.
  function releaseNotes(text, version) {
    if (!text.trim()) return '';
    const [intro, ...sections] = text.split(/^## /m);
    const notes = sections.map((section) => {
      const [first, ...rest] = section.split(/\r?\n/);
      return { version: first.trim(), body: rest.join('\n') };
    });
    const current = notes.findIndex((n) => n.version === version);
    const open = current === -1 ? 0 : current;
    return component('release-notes', {
      intro: md.render(intro.replace(/^#\s.*$/m, '').trim()),
      versions: notes.map((n, i) => component('release-note', { version: n.version, body: md.render(n.body.trim()), open: i === open, current: i === current })).join(''),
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

  // The release notes are extra: without them the page still shows the version and folder.
  Promise.all([getJson('api/version'), getJson('api/release-notes').catch(() => ({ content: '' }))])
    .then(([info, notes]) => {
      setDateFormat(notes.dateFormat); // release dates in DATEFORMAT, as everywhere else
      render(info, notes.content || '');
    })
    .catch((err) => {
      contentEl.innerHTML = loadError('the version', err);
    });
})();
