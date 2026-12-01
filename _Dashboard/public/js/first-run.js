// The installed app's first-run page: choose a data folder, say what's in it, then wait for
// the app to start on it. It runs before the app's server, so it uses none of the app's
// shared scripts.
(function () {
  'use strict';

  const form = document.getElementById('first-run-form');
  const input = document.getElementById('first-run-folder');
  const kindEl = document.getElementById('first-run-kind');
  const errorEl = form.querySelector('.form-error');
  const startingEl = document.getElementById('first-run-starting');

  // What choosing the folder will do, from what's in it (appconfig.js folderKind).
  const KINDS = {
    entities: 'This folder holds an Octapu setup with an entities.csv. It will be used as it is.',
    single: "This folder holds one organisation's Octapu folders. It will be used as it is.",
    empty: "This folder is empty or doesn't exist yet. It will be made, with your own organisation and a Demo one.",
    other: 'This folder has other things in it. Octapu will add its own files beside them, with your own organisation and a Demo one.',
  };

  const post = (body) =>
    fetch('api/first-run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((res) => res.json());

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }

  // Checks the folder as it's typed, a moment after typing stops.
  let checking = 0;
  function check() {
    clearTimeout(checking);
    checking = setTimeout(async () => {
      const folder = input.value.trim();
      if (!folder) return (kindEl.textContent = '');
      try {
        const result = await post({ folder, check: true });
        kindEl.textContent = result.error || KINDS[result.kind] || '';
      } catch {
        kindEl.textContent = '';
      }
    }, 300);
  }
  input.addEventListener('input', check);

  // The app then starts in place of this page: wait for it, then open it.
  async function waitForApp() {
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 500));
      try {
        const version = await fetch('api/version').then((res) => res.json());
        if (!version.firstRun) return location.replace('./');
      } catch {
        // Still starting.
      }
    }
    startingEl.textContent = 'Octapu System is taking a long time to start. Try reloading this page.';
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showError('');
    try {
      const result = await post({ folder: input.value.trim() });
      if (!result.ok) return showError(result.error || 'That folder can’t be used.');
      form.hidden = true;
      startingEl.hidden = false;
      waitForApp();
    } catch {
      showError('Octapu System isn’t answering. Is it still running?');
    }
  });

  fetch('api/first-run')
    .then((res) => res.json())
    .then((data) => {
      input.value = data.suggested;
      check();
    })
    .catch(() => {});
})();
