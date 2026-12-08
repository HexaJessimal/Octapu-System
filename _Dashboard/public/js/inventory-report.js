// The Financial Overview's Report tab: one month day by day (the last whole month unless another
// is picked), against the month before, with each tentacle's money, the products sold and what
// went to Service suppliers. Generate report saves it as one standalone HTML file.
(function () {
  'use strict';
  const { component, getJson, loadError, escapeHtml, rules, setDateFormat, displayDate, reportFile } = window.PMS;
  const { H, PAD, TREND_COLOUR, r1, dayOf, tickMoney, barPath, niceScale, trendOf } = window.PMS.healthChart;
  const { formatMoney, formatQuantity } = rules;
  const INKS = rules.INVENTORY_INKS;

  const panels = { overview: document.getElementById('overview-panel'), report: document.getElementById('report-panel') };
  if (!panels.overview || !panels.report) return;
  const panel = panels.report;
  const tabs = Array.from(document.querySelectorAll('[data-tab]'));
  const TITLES = { overview: 'Financial Overview', report: 'Financial Report' };

  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const monthName = (month) => MONTH_NAMES[Number(month.slice(5, 7)) - 1] + ' ' + month.slice(0, 4);
  const nextMonth = (month) => {
    const [year, m] = month.split('-').map(Number);
    return m === 12 ? year + 1 + '-01' : year + '-' + String(m + 1).padStart(2, '0');
  };
  const tentacleHref = (id) => 'tentacle.html?id=' + encodeURIComponent(id);
  const rowHref = (table, id) => 'inventory.html?table=' + table + '&id=' + encodeURIComponent(id);

  // ---------- tabs ----------

  // The Report is only fetched the first time it's shown. The month picked is kept in the address.
  let loaded = false;
  function show(tab) {
    Object.keys(panels).forEach((key) => {
      panels[key].hidden = key !== tab;
    });
    tabs.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.tab === tab)));
    document.title = TITLES[tab] + ' · Octapu System';
    const params = new URLSearchParams(location.search);
    if (tab === 'report') params.set('tab', 'report');
    else {
      params.delete('tab');
      params.delete('month');
    }
    const query = params.toString();
    history.replaceState(null, '', query ? '?' + query : location.pathname);
    if (tab === 'report' && !loaded) load(params.get('month') || '');
    // A chart drawn while its tab was hidden had no width to fit, so both are redrawn.
    window.dispatchEvent(new Event('resize'));
  }

  // ---------- figures ----------

  const money = (n) => (n === null || n === undefined ? '—' : formatMoney(n));
  const cell = (content, number, title) => component('inventory-cell', { content, className: number ? 'is-number' : '', title });
  const table = (columns, rows, empty, foot) =>
    component('inventory-table', {
      head: columns.map(([label, number]) => component('inventory-head', { label, number })).join(''),
      rows: (rows.length ? rows.join('') : component('label-no-rows', { span: columns.length, message: empty })) + (foot || ''),
    });
  // In the complete colour while in credit, the alert colour in debt, plain at £0 to the penny.
  const healthHtml = (n) => component('inventory-money', { text: money(n), out: n <= -0.005, health: n >= 0.005 });
  const outHtml = (n) => component('inventory-money', { text: money(n ? -n : 0), out: n > 0 });

  // A total, and how it compares with the month before: more in or a better health is good news,
  // more out is bad. While the month is still going, it's against all of the month before.
  function fact(label, n, pending, kind, before, data) {
    const shown = kind === 'out' ? -n : n;
    const value = component('inventory-total', { text: money(shown), out: kind !== 'in' && shown <= -0.005, health: kind === 'health' && shown >= 0.005, pending: pending ? formatMoney(kind === 'out' ? -pending : pending) : '' });
    const change = Math.round((n - before) * 100) / 100;
    const what = (data.month === data.thisMonth ? 'all of ' : '') + monthName(data.previous.month);
    const better = kind === 'out' ? change < 0 : change > 0;
    const text = !change ? 'The same as ' + what : (change > 0 ? '↑ ' : '↓ ') + formatMoney(Math.abs(change)) + (change > 0 ? ' more than ' : ' less than ') + what;
    const was = formatMoney(kind === 'out' && before ? -before : before);
    return component('fact', { label, value: value + component('inventory-report-change', { text, was, tone: !change ? '' : better ? 'good' : 'bad' }) });
  }

  function tentacleRows(data) {
    return data.tentacles.map((t) =>
      component('inventory-row', {
        className: 'org-level-' + (t.level > 2 ? 'deep' : t.level),
        cells: [
          cell(component('inventory-tentacle-name', { name: t.name, level: t.level, unknown: t.unknown, href: t.unknown ? '' : tentacleHref(t.id) })),
          cell(escapeHtml(money(t.in)), true),
          cell(outHtml(t.out), true),
          cell(healthHtml(t.health), true),
        ].join(''),
      })
    );
  }

  function productRows(data) {
    const known = (id) => data.tentacles.some((t) => !t.unknown && t.id === id);
    return data.products.map((p) =>
      component('inventory-row', {
        cells: [
          cell(component('inventory-ref', { id: p.id, ink: INKS.products, href: p.name ? rowHref('products', p.id) : '' })),
          cell(window.PMS.markdown.inline(p.name || '—')),
          cell(p.tentacle ? component('inventory-ref', { id: p.tentacle, ink: INKS.tentacle, href: known(p.tentacle) ? tentacleHref(p.tentacle) : '' }) : ''),
          cell(escapeHtml(formatQuantity(p.quantity)), true),
          cell(escapeHtml(money(p.income)), true),
        ].join(''),
      })
    );
  }

  // The month's money out for each supplier (lines with none are Other), then the total, highlighted.
  function expenseRows(data) {
    return data.expenses.map((e) =>
      component('inventory-row', {
        cells: [
          cell(e.supplier ? component('inventory-ref', { id: e.supplier, name: e.supplierName, ink: INKS.suppliers, href: e.supplierName ? rowHref('suppliers', e.supplier) : '' }) : escapeHtml(e.supplierName)),
          cell(outHtml(e.out), true),
        ].join(''),
      })
    );
  }
  const expenseTotal = (data) => component('inventory-report-total', { span: 1, label: 'Total for ' + monthName(data.month), value: outHtml(data.expenseTotal) });

  // ---------- the chart ----------

  let drawn = null; // the chart on screen, for the tooltip

  const LINE_COLOUR = 'var(--text)';

  // The month's own health at the end of each day, a point in the middle of the day's bars,
  // starting at £0 on the 1st so the line ends on the card's Financial health, with its trend.
  // While the month is still going, its projection carries the line on to the month's end.
  function dailyChart(data, width) {
    const first = dayOf(data.month + '-01');
    const end = dayOf(nextMonth(data.month) + '-01');
    const centre = (date) => dayOf(date) + 0.5;
    const pennies = (n) => Math.round(n * 100) / 100 || 0;
    const start = data.overall.start;
    const values = data.overall.values.map((v) => pennies(v - start));
    const futureDays = data.projection ? data.projection.days.map((d) => Object.assign({}, d, { value: pennies(d.value - start) })) : [];
    const points = [{ day: first, value: 0 }].concat(data.days.map((d, i) => ({ day: centre(d.date), value: values[i] })));
    const projected = futureDays.length ? [points[points.length - 1]].concat(futureDays.map((d) => ({ day: centre(d.date), value: d.value }))) : [];
    const trend = trendOf(points);

    const all = [0].concat(
      points.concat(projected).map((p) => p.value),
      data.days.concat(futureDays).flatMap((d) => [d.in, -d.out]),
      trend ? [trend(first), trend(end)] : []
    );
    const scale = niceScale(Math.min(...all), Math.max(...all));
    const plotRight = width - PAD.right;
    const xOfDay = (day) => r1(PAD.left + ((day - first) / (end - first)) * (plotRight - PAD.left));
    const y = (v) => r1(H - PAD.bottom - ((v - scale.bottom) / (scale.top - scale.bottom)) * (H - PAD.top - PAD.bottom));

    let body = '';
    for (let v = scale.bottom; v <= scale.top + scale.step / 2; v += scale.step) {
      const value = Number(v.toFixed(6));
      body += component('chart-gridline', { x1: PAD.left, x2: plotRight, y: y(value) });
      body += component('chart-tick', { x: PAD.left - 8, y: y(value) + 4, anchor: 'end', text: tickMoney(value) });
    }

    // Each day's money in rises from £0 and its money out falls from it; projected days are outlines.
    const band = xOfDay(first + 1) - xOfDay(first);
    const barWidth = r1(Math.min(18, Math.max(2, band * 0.6)));
    const bars = (d, projected) => {
      const left = r1(xOfDay(dayOf(d.date)) + (band - barWidth) / 2);
      if (d.in) body += component('inventory-health-bar', { series: 'complete', projected, d: barPath(left, barWidth, y(0), y(d.in)) });
      if (d.out) body += component('inventory-health-bar', { series: 'alert', projected, d: barPath(left, barWidth, y(0), y(-d.out)) });
    };
    data.days.forEach((d) => bars(d, false));
    futureDays.forEach((d) => bars(d, true));
    // Days are numbered under their bars, as many as fit at about 28px each, always the 1st.
    const total = end - first;
    const every = Math.ceil(total / Math.max(1, Math.floor((plotRight - PAD.left) / 28)));
    for (let k = 0; k < total; k += every) body += component('chart-tick', { x: r1(xOfDay(first + k) + band / 2), y: H - 8, anchor: 'middle', text: String(k + 1) });
    body += component('chart-gridline', { x1: PAD.left, x2: plotRight, y: y(0) });
    body += component('chart-crosshair', { top: PAD.top, bottom: H - PAD.bottom });

    // The trend behind the line, and the projection carrying it on.
    if (trend) body += component('inventory-health-line', { colour: TREND_COLOUR, style: 'is-trend', d: 'M' + xOfDay(first) + ' ' + y(trend(first)) + ' L' + xOfDay(end) + ' ' + y(trend(end)) });
    const path = (list) => list.map((p, k) => (k ? 'L' : 'M') + xOfDay(p.day) + ' ' + y(p.value)).join(' ');
    if (projected.length > 1) body += component('inventory-health-line', { colour: LINE_COLOUR, style: 'is-projection', d: path(projected) });
    body += component('inventory-health-line', { colour: LINE_COLOUR, style: 'is-overall', d: path(points) });
    const last = points[points.length - 1];
    body += component('inventory-health-dot', { colour: LINE_COLOUR, x: xOfDay(last.day), y: y(last.value), r: 4 });

    // A hover band over each day, then each projected day.
    const hit = (date, index, label) => component('chart-hit', { x: xOfDay(dayOf(date)), y: PAD.top, width: r1(Math.max(1, band)), height: H - PAD.top - PAD.bottom, index, label });
    data.days.forEach((d, i) => {
      body += hit(d.date, i, displayDate(d.date) + ': ' + formatMoney(values[i]));
    });
    futureDays.forEach((d, k) => {
      body += hit(d.date, 'p' + k, 'Projected for ' + displayDate(d.date));
    });

    drawn = { data, values, futureDays, centre, xOfDay, plotRight };
    const keys = component('inventory-report-key', { colour: LINE_COLOUR, style: 'is-overall', label: 'Financial health' }) +
      (trend ? component('inventory-report-key', { colour: TREND_COLOUR, style: 'is-trend', label: 'Trend' }) : '') +
      (futureDays.length ? component('inventory-report-key', { colour: LINE_COLOUR, style: 'is-projection', label: 'Projection to the month’s end' }) : '') +
      component('inventory-health-bar-key', { series: 'complete', label: 'In each day' }) +
      component('inventory-health-bar-key', { series: 'alert', label: 'Out each day' });
    return component('inventory-report-chart', {
      legend: keys,
      svg: component('chart-svg', { width, height: H, label: 'Financial health each day of ' + monthName(data.month), body }),
    });
  }

  function drawChart() {
    const host = panel.querySelector('[data-report-chart]');
    if (host && latest && !panel.hidden) host.innerHTML = dailyChart(latest, Math.max(320, Math.round(host.clientWidth)));
  }

  // The day's figures: the health so far this month, and the day's money in and out.
  function showTip(hit) {
    const card = hit.closest('[data-chart]');
    const tip = card.querySelector('.chart-tip');
    const { data, values, futureDays } = drawn;
    const projected = hit.dataset.index.startsWith('p');
    const k = Number(projected ? hit.dataset.index.slice(1) : hit.dataset.index);
    const day = projected ? futureDays[k] : data.days[k];
    tip.innerHTML =
      component('chart-tip-head', { date: (projected ? 'Projected for ' : '') + displayDate(day.date) }) +
      component('inventory-health-tip-row', { colour: LINE_COLOUR, style: projected ? 'is-projection' : 'is-overall', value: formatMoney(projected ? day.value : values[k]), label: 'Financial health' }) +
      component('inventory-health-tip-bar', { series: 'complete', value: formatMoney(day.in), label: 'in' }) +
      component('inventory-health-tip-bar', { series: 'alert', value: formatMoney(day.out ? -day.out : 0), label: 'out' }) +
      (projected ? component('inventory-health-tip-note', { text: 'Last year’s same month and 10% of the recent average monthly profit, spread over the month, with any repeating payments due' }) : '');
    const at = r1(drawn.xOfDay(drawn.centre(day.date)));
    const cross = card.querySelector('.chart-crosshair');
    cross.setAttribute('x1', at);
    cross.setAttribute('x2', at);
    cross.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.classList.toggle('is-left', at > (PAD.left + drawn.plotRight) / 2);
  }

  function hideTip(card) {
    card.querySelector('.chart-crosshair').setAttribute('visibility', 'hidden');
    card.querySelector('.chart-tip').hidden = true;
  }

  const hitOf = (e) => e.target.closest && e.target.closest('.chart-hit');
  panel.addEventListener('pointerover', (e) => hitOf(e) && showTip(hitOf(e)));
  panel.addEventListener('focusin', (e) => hitOf(e) && showTip(hitOf(e)));
  panel.addEventListener('pointerout', (e) => hitOf(e) && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.chart-hit')) && hideTip(hitOf(e).closest('[data-chart]')));
  panel.addEventListener('focusout', (e) => hitOf(e) && hideTip(hitOf(e).closest('[data-chart]')));

  // ---------- page ----------

  let latest = null;

  function render(data) {
    latest = data;
    setDateFormat(data.dateFormat);
    const t = data.totals;
    const p = data.previous;
    const current = data.month === data.thisMonth;
    panel.innerHTML = component('inventory-report', {
      months: data.months.map((month) => component('inventory-report-month', { value: month, label: monthName(month) + (month === data.thisMonth ? ' (so far)' : ''), selected: month === data.month })).join(''),
      title: monthName(data.month) + (current ? ' so far' : ''),
      facts: fact('Money in', t.in, t.pendingIn, 'in', p.in, data) + fact('Money out', t.out, t.pendingOut, 'out', p.out, data) + fact('Financial health', t.health, 0, 'health', p.health, data),
      note: 'Approved lines only, with pending lines under each total. Financial health here is the month’s money in less its money out, so the chart’s line starts at £0 on the 1st.',
      tentacles: table([['Tentacle'], ['In', true], ['Out', true], ['Health', true]], tentacleRows(data), 'No tentacles yet.'),
      products: table([['Cat ID'], ['Name'], ['Tentacle'], ['Sold', true], ['Income', true]], productRows(data), 'No products sold this month.'),
      expenses: table([['Supplier'], ['Total Out', true]], expenseRows(data), 'No money out this month.', data.expenses.length ? expenseTotal(data) : ''),
    });
    drawChart();
  }

  function load(month) {
    loaded = true;
    return getJson('api/inventory-report' + (month ? '?month=' + encodeURIComponent(month) : ''))
      .then(render)
      .catch((err) => {
        panel.innerHTML = loadError('the report', err);
      });
  }

  // Picking a month redraws the tab for it, and keeps it in the address.
  panel.addEventListener('change', (e) => {
    const select = e.target.closest && e.target.closest('[data-report-month]');
    if (!select) return;
    const params = new URLSearchParams(location.search);
    params.set('month', select.value);
    history.replaceState(null, '', '?' + params.toString());
    load(select.value).then(() => {
      const again = panel.querySelector('[data-report-month]');
      if (again) again.focus();
    });
  });

  // ---------- Generate report ----------

  // Left out of the saved file: the month picker and button, and the chart's hover layers.
  const LEFT_OUT = '.finance-report-bar, .chart-tip, .chart-crosshair, .chart-hit';

  async function generate(button) {
    const message = panel.querySelector('[data-report-message]');
    const link = panel.querySelector('[data-report-download]');
    button.disabled = true;
    message.textContent = 'Putting the report together…';
    try {
      const entity = (window.PMS_ENTITIES || []).find((e) => e.dir === window.PMS_ENTITY);
      const title = 'Financial report: ' + monthName(latest.month) + (latest.month === latest.thisMonth ? ' (so far)' : '');
      const html = component('finance-report-document', {
        title,
        entity: entity ? entity.name : 'Octapu System',
        generated: displayDate(reportFile.today()),
        stylesheet: await reportFile.stylesheet(),
        report: reportFile.staticCopy(panel, LEFT_OUT),
      });
      const name = 'Financial report ' + latest.month + '.html';
      reportFile.save(link, html, name);
      message.textContent = 'Saved as “' + name + '”. Open it in any browser, or print it to PDF.';
    } catch (_) {
      message.textContent = 'Could not put the report together. Check the dashboard is still running and try again.';
    } finally {
      button.disabled = false;
    }
  }

  panel.addEventListener('click', (e) => {
    const button = e.target.closest && e.target.closest('[data-generate-report]');
    if (button && latest) generate(button);
  });

  // The chart is drawn at the card's width, so its text stays the same size: redrawn when that changes.
  let resizing = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizing);
    resizing = setTimeout(drawChart, 100);
  });

  // An edit elsewhere on the page (a status in the Todos) can change the figures.
  window.PMS.status.onChange(() => loaded && latest && load(latest.month));

  tabs.forEach((button) => button.addEventListener('click', () => show(button.dataset.tab)));
  show(new URLSearchParams(location.search).get('tab') === 'report' ? 'report' : 'overview');
})();
