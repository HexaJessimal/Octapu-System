// What both Generate report buttons share (the Dashboard's and the Financial Overview's): the
// dashboard's styles packed into the file, a tab made static, and the file handed to the browser
// to save. The saved page opens anywhere, with no dashboard running.
(function () {
  'use strict';

  const fetchText = (url) =>
    fetch(url).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    });

  // The stylesheet's SVG icons, such as the status ticks, written into it as data, so the
  // file needs nothing beside it.
  async function withIcons(css, base) {
    const urls = [...new Set([...css.matchAll(/url\('([^']+\.svg)'\)/g)].map((m) => m[1]))];
    const data = await Promise.all(urls.map(async (url) => 'data:image/svg+xml,' + encodeURIComponent(await fetchText(new URL(url, base))).replace(/'/g, '%27')));
    return urls.reduce((text, url, i) => text.split("url('" + url + "')").join("url('" + data[i] + "')"), css);
  }

  // The dashboard's stylesheet and the entity's colours, as one data address for a <link>.
  async function stylesheet() {
    const sheet = new URL('css/style.css', location.href);
    const [css, colours] = await Promise.all([fetchText(sheet), fetchText('api/colours.css')]);
    return 'data:text/css;charset=utf-8,' + encodeURIComponent((await withIcons(css, sheet)) + '\n' + colours);
  }

  // A tab as it looks now, made static: `leftOut` (a selector) removed, and links losing their
  // address, as the pages they point to aren't in the file.
  function staticCopy(panel, leftOut) {
    const copy = panel.cloneNode(true);
    copy.querySelectorAll(leftOut).forEach((el) => el.remove());
    copy.querySelectorAll('[href]').forEach((el) => el.removeAttribute('href'));
    copy.querySelectorAll('[tabindex]').forEach((el) => el.removeAttribute('tabindex'));
    return copy.innerHTML;
  }

  // Hands `html` to the browser as a download called `name` through the hidden `link`.
  function save(link, html, name) {
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // Today as YYYY-MM-DD in local time, in any browser.
  const today = () => new Date().toLocaleDateString('sv-SE');

  window.PMS.reportFile = { fetchText, withIcons, stylesheet, staticCopy, save, today };
})();
