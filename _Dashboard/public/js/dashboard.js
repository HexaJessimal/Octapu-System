// Dashboard: the Overview and Report tabs, and Generate report, which saves both tabs as one
// standalone HTML file that opens anywhere, with no dashboard running.
(function () {
  'use strict';
  const { component, displayDate, reportFile } = window.PMS;

  const panels = { overview: document.getElementById('overview-panel'), report: document.getElementById('report-panel') };
  if (!panels.overview || !panels.report) return;
  const tabs = Array.from(document.querySelectorAll('[data-tab]'));
  const TITLES = { overview: 'Overview', report: 'Report' };

  // Both tabs stay in the page, so switching never reloads anything.
  function show(tab) {
    Object.keys(panels).forEach((key) => {
      panels[key].hidden = key !== tab;
    });
    tabs.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.tab === tab)));
    document.title = TITLES[tab] + ' · Octapu System';
    const params = new URLSearchParams(location.search);
    if (tab === 'report') params.set('tab', 'report');
    else params.delete('tab');
    const query = params.toString();
    history.replaceState(null, '', query ? '?' + query : location.pathname);
  }

  tabs.forEach((button) => button.addEventListener('click', () => show(button.dataset.tab)));
  show(new URLSearchParams(location.search).get('tab') === 'report' ? 'report' : 'overview');

  // ---------- Generate report ----------

  // Left out of the saved file: what only works inside the dashboard (hover layers, menus, and
  // add, drag and collapse buttons), and the table of every report, which stays on the tab.
  const LEFT_OUT = '.folder-button, .chart-tip, .chart-crosshair, .chart-hit, .report-actions, .add-button, .status-caret, .check-caret, [data-drag], .collapse-button, .report-table, .gantt-toolbar, .gantt-none';

  // The Timeline hides rows away from the months on screen, so for the copy it shows every
  // row and redraws its arrows, then goes back. That needs the Overview laid out, so a
  // hidden Overview is laid out unseen while the copy is made.
  function overviewCopy() {
    const panel = panels.overview;
    const wasHidden = panel.hidden;
    if (wasHidden) {
      panel.style.visibility = 'hidden';
      panel.style.position = 'absolute';
      panel.hidden = false;
    }
    window.dispatchEvent(new Event('pms:report-start'));
    try {
      return staticCopy(panel);
    } finally {
      window.dispatchEvent(new Event('pms:report-end'));
      if (wasHidden) {
        panel.hidden = true;
        panel.style.visibility = '';
        panel.style.position = '';
      }
    }
  }

  const staticCopy = (panel) => reportFile.staticCopy(panel, LEFT_OUT);

  async function generate(button) {
    const message = panels.report.querySelector('[data-report-message]');
    const link = panels.report.querySelector('[data-report-download]');
    button.disabled = true;
    message.textContent = 'Putting the report together…';
    try {
      const today = reportFile.today();
      const html = component('report-document', {
        title: 'Octapu System report',
        generated: displayDate(today),
        stylesheet: await reportFile.stylesheet(),
        overview: overviewCopy(),
        report: staticCopy(panels.report),
      });
      const name = 'Octapu System report ' + today + '.html';
      reportFile.save(link, html, name);
      message.textContent = 'Saved as “' + name + '”. Open it in any browser, or print it to PDF.';
    } catch (_) {
      message.textContent = 'Could not put the report together. Check the dashboard is still running and try again.';
    } finally {
      button.disabled = false;
    }
  }

  panels.report.addEventListener('click', (e) => {
    const button = e.target.closest('[data-generate-report]');
    if (button) generate(button);
  });
})();
