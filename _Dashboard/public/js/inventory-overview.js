// The Inventory Overview: money in and out, financial health over time, each tentacle's
// health, and each product's costs, stock and sales, all worked out from the Inventory CSVs.
(function () {
  'use strict';
  const { component, getJson, loadError, escapeHtml, rules, setDateFormat, displayDate } = window.PMS;

  const contentEl = document.getElementById('content');
  const { formatMoney, formatQuantity } = rules;

  const money = (n, unit) => (n === null || n === undefined ? '—' : formatMoney(n, unit));
  const quantity = (n) => (n === null || n === undefined ? '—' : formatQuantity(n));
  const pendingText = (n) => (n ? formatMoney(n) : '');

  const total = (label, n, pending, kind) => component('fact', {
    label,
    value: component('inventory-total', { text: money(n), out: kind === 'out' || (kind === 'health' && n < 0), health: kind === 'health', pending: pendingText(pending) }),
  });

  const head = (columns) => columns.map(([label, number]) => component('inventory-head', { label, number })).join('');
  const cell = (content, number, title) => component('inventory-cell', { content, className: number ? 'is-number' : '', title });
  const table = (columns, rows, empty) =>
    component('inventory-table', {
      head: head(columns),
      rows: rows.length ? rows.join('') : component('label-no-rows', { span: columns.length, message: empty }),
    });

  // Health is in the complete colour while in credit, and the alert colour once money out passes money in.
  const healthHtml = (n) => component('inventory-money', { text: money(n), out: n < 0, health: true });

  function tentacleRows(tentacles) {
    return tentacles.map((t) =>
      component('inventory-row', {
        className: 'org-level-' + (t.level > 2 ? 'deep' : t.level),
        cells: [
          cell(component('inventory-tentacle-name', { name: t.name, level: t.level, unknown: t.unknown })),
          cell(escapeHtml(money(t.in)), true),
          cell(component('inventory-money', { text: money(t.out ? -t.out : 0), out: t.out > 0 }), true),
          cell(healthHtml(t.health), true),
          cell(escapeHtml(t.pendingIn ? money(t.pendingIn) : '—'), true),
          cell(escapeHtml(t.pendingOut ? money(-t.pendingOut) : '—'), true),
          cell(healthHtml(t.total), true, 'Health including every tentacle under this one'),
        ].join(''),
      })
    );
  }

  function productRows(products) {
    return products.map((p) =>
      component('inventory-row', {
        cells: [
          cell(component('inventory-id', { id: p.id })),
          cell(escapeHtml(p.name)),
          cell(escapeHtml(p.tentacle)),
          cell(escapeHtml(money(p.unitCost, true) + (p.incomplete ? '*' : '')), true, p.incomplete ? 'Something in its recipe has no cost yet, so this leaves it out.' : p.unitCost === null ? 'No recipe yet' : ''),
          cell(escapeHtml(quantity(p.produced)), true),
          cell(escapeHtml(quantity(p.sold)), true),
          cell(escapeHtml(quantity(p.stock)), true),
          cell(escapeHtml(quantity(p.onOrder)), true),
          cell(escapeHtml(money(p.materialSpend)), true, 'Produced × cost per unit, at the latest material costs'),
          cell(escapeHtml(money(p.income)), true),
        ].join(''),
      })
    );
  }

  // ---------- health over time ----------

  const H = 240;
  const PAD = { top: 12, right: 16, bottom: 28, left: 72 };
  // A tentacle keeps its colour by its place in Tentacles.csv, so adding lines never repaints the others.
  const COLOURS = ['--accent', '--tentacle', '--project', '--caution', '--pending', '--text-soft'];
  const r1 = (n) => Math.round(n * 10) / 10;
  const dayOf = (date) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86400000;
  // Months are YYYY-MM.
  const monthStart = (month) => dayOf(month + '-01');
  const nextMonth = (month) => {
    const [year, m] = month.split('-').map(Number);
    return m === 12 ? year + 1 + '-01' : year + '-' + String(m + 1).padStart(2, '0');
  };
  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthName = (month) => MONTH_NAMES[Number(month.slice(5, 7)) - 1] + ' ' + month.slice(0, 4);

  // A bar from `base` to `end` (above or below it), rounded only at the end away from £0.
  function barPath(left, width, base, end) {
    const right = r1(left + width);
    const r = Math.min(3, width / 2, Math.abs(base - end));
    const s = end < base ? 1 : -1; // which way the corners curve back towards the base
    return `M${left} ${base} L${left} ${r1(end + s * r)} Q${left} ${end} ${r1(left + r)} ${end} L${r1(right - r)} ${end} Q${right} ${end} ${right} ${r1(end + s * r)} L${right} ${base} Z`;
  }
  const tickMoney = (n) => formatMoney(n).replace(/\.00$/, '');
  let drawn = null; // the chart on screen, for the tooltip

  // A tidy axis: 1, 2 or 5 times a power of ten, about four steps, always taking in £0.
  function niceScale(low, high) {
    low = Math.min(0, low);
    high = Math.max(0, high);
    if (high === low) high = 1;
    const rough = (high - low) / 4;
    const power = Math.pow(10, Math.floor(Math.log10(rough)));
    const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough);
    return { bottom: Math.floor(low / step) * step, top: Math.ceil(high / step) * step, step };
  }

  function healthChart(data, width) {
    const { dates, overall, tentacles } = data.history;
    if (!dates.length) return component('inventory-health-empty');
    const colourOf = (id) => 'var(' + COLOURS[Math.max(0, data.tentacles.findIndex((t) => t.id === id)) % COLOURS.length] + ')';
    const series = [{ label: 'Overall', colour: 'var(--text)', overall: true, values: overall }].concat(
      tentacles.map((t) => ({ label: t.name, colour: colourOf(t.id), values: t.health }))
    );

    const { months } = data.history;
    const all = series.flatMap((s) => s.values).concat(months.flatMap((m) => [m.in, -m.out]));
    const scale = niceScale(Math.min(...all), Math.max(...all));
    const plotRight = width - PAD.right;
    // Time runs from the start of the first month to the end of the last, so each month's bars
    // sit over the dates they add up.
    const first = monthStart(months[0].month);
    const span = monthStart(nextMonth(months[months.length - 1].month)) - first;
    const xOfDay = (day) => r1(PAD.left + ((day - first) / span) * (plotRight - PAD.left));
    const x = (i) => xOfDay(dayOf(dates[i]));
    const y = (v) => r1(H - PAD.bottom - ((v - scale.bottom) / (scale.top - scale.bottom)) * (H - PAD.top - PAD.bottom));

    let body = '';
    for (let v = scale.bottom; v <= scale.top + scale.step / 2; v += scale.step) {
      const value = Number(v.toFixed(6));
      body += component('chart-gridline', { x1: PAD.left, x2: plotRight, y: y(value) });
      body += component('chart-tick', { x: PAD.left - 8, y: y(value) + 4, anchor: 'end', text: tickMoney(value) });
    }

    // Each month's money in rises from £0 and its money out falls from it, behind the lines.
    // Months are named under their bars, as many as fit at about 80px each, always the latest.
    const every = Math.ceil(months.length / Math.max(1, Math.floor((plotRight - PAD.left) / 80)));
    months.forEach((m, i) => {
      const left = xOfDay(monthStart(m.month));
      const band = xOfDay(monthStart(nextMonth(m.month))) - left;
      const barWidth = r1(Math.min(32, Math.max(3, band * 0.5)));
      const barLeft = r1(left + (band - barWidth) / 2);
      if (m.in) body += component('inventory-health-bar', { series: 'complete', d: barPath(barLeft, barWidth, y(0), y(m.in)) });
      if (m.out) body += component('inventory-health-bar', { series: 'alert', d: barPath(barLeft, barWidth, y(0), y(-m.out)) });
      if ((months.length - 1 - i) % every === 0) body += component('chart-tick', { x: r1(left + band / 2), y: H - 8, anchor: 'middle', text: monthName(m.month) });
    });
    body += component('chart-gridline', { x1: PAD.left, x2: plotRight, y: y(0) });
    body += component('chart-crosshair', { top: PAD.top, bottom: H - PAD.bottom });

    // Tentacles first, so the overall line sits on top.
    const path = (values) => values.map((v, i) => (i ? 'L' : 'M') + x(i) + ' ' + y(v)).join(' ');
    series.slice(1).concat(series[0]).forEach((s) => {
      if (dates.length > 1) body += component('inventory-health-line', { colour: s.colour, overall: s.overall, d: path(s.values) });
      // A single date has no line to draw, so each series is a dot; otherwise only the overall's latest.
      if (dates.length === 1 || s.overall) body += component('inventory-health-dot', { colour: s.colour, x: x(dates.length - 1), y: y(s.values[dates.length - 1]), r: s.overall ? 4 : 3 });
    });

    // A hover band for each date, reaching halfway to its neighbours.
    dates.forEach((date, i) => {
      const left = i ? (x(i - 1) + x(i)) / 2 : PAD.left;
      const right = i < dates.length - 1 ? (x(i) + x(i + 1)) / 2 : plotRight;
      body += component('chart-hit', { x: r1(left), y: PAD.top, width: r1(Math.max(1, right - left)), height: H - PAD.top - PAD.bottom, index: i, label: displayDate(date) + ': ' + formatMoney(overall[i]) });
    });

    drawn = { series, dates, months, x, plotRight };
    return component('inventory-health-chart', {
      legend:
        series.map((s) => component('inventory-health-key', { colour: s.colour, overall: s.overall, label: s.label })).join('') +
        component('inventory-health-bar-key', { series: 'complete', label: 'In each month' }) +
        component('inventory-health-bar-key', { series: 'alert', label: 'Out each month' }),
      svg: component('chart-svg', { width, height: H, label: 'Financial health over time, overall and for each tentacle', body }),
    });
  }

  function drawHealth(data) {
    const host = contentEl.querySelector('[data-health-chart]');
    if (host) host.innerHTML = healthChart(data, Math.max(320, Math.round(host.clientWidth)));
  }

  function showTip(hit) {
    const card = hit.closest('[data-chart]');
    const i = Number(hit.dataset.index);
    const cross = card.querySelector('.chart-crosshair');
    cross.setAttribute('x1', drawn.x(i));
    cross.setAttribute('x2', drawn.x(i));
    cross.setAttribute('visibility', 'visible');
    const tip = card.querySelector('.chart-tip');
    tip.innerHTML =
      component('chart-tip-head', { date: displayDate(drawn.dates[i]) }) +
      drawn.series.map((s) => component('inventory-health-tip-row', { colour: s.colour, overall: s.overall, value: formatMoney(s.values[i]), label: s.label })).join('') +
      monthTip(drawn.months.find((m) => drawn.dates[i].startsWith(m.month)));
    tip.hidden = false;
    // In the top corner away from the crosshair, so it never covers the point being read.
    tip.classList.toggle('is-left', drawn.x(i) > (PAD.left + drawn.plotRight) / 2);
  }

  // The month's totals under the date's figures, as the bars behind them show.
  const monthTip = (m) =>
    component('inventory-health-tip-month', { month: monthName(m.month) }) +
    component('inventory-health-tip-bar', { series: 'complete', value: formatMoney(m.in), label: 'in' }) +
    component('inventory-health-tip-bar', { series: 'alert', value: formatMoney(m.out ? -m.out : 0), label: 'out' });

  function hideTip(card) {
    card.querySelector('.chart-crosshair').setAttribute('visibility', 'hidden');
    card.querySelector('.chart-tip').hidden = true;
  }

  const hitOf = (e) => e.target.closest && e.target.closest('.chart-hit');
  contentEl.addEventListener('pointerover', (e) => hitOf(e) && showTip(hitOf(e)));
  contentEl.addEventListener('focusin', (e) => hitOf(e) && showTip(hitOf(e)));
  contentEl.addEventListener('pointerout', (e) => hitOf(e) && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.chart-hit')) && hideTip(hitOf(e).closest('[data-chart]')));
  contentEl.addEventListener('focusout', (e) => hitOf(e) && hideTip(hitOf(e).closest('[data-chart]')));

  // ---------- page ----------

  let latest = null;

  function render(data) {
    latest = data;
    setDateFormat(data.dateFormat);
    const t = data.totals;
    contentEl.innerHTML = component('inventory-overview', {
      facts: total('Money in', t.in, t.pendingIn) + total('Money out', t.out ? -t.out : 0, t.pendingOut ? -t.pendingOut : 0, 'out') + total('Financial health', t.health, 0, 'health'),
      tentacles: table(
        [['Tentacle'], ['In', true], ['Out', true], ['Health', true], ['Pending in', true], ['Pending out', true], ['With sub-tentacles', true]],
        tentacleRows(data.tentacles),
        'No tentacles yet.'
      ),
      products: table(
        [['Cat ID'], ['Name'], ['Tentacle'], ['Cost per unit', true], ['Produced', true], ['Sold', true], ['Stock', true], ['On order', true], ['Material spend', true], ['Income', true]],
        productRows(data.products),
        'No products yet.'
      ),
    });
    drawHealth(data);
  }

  // The chart is drawn at the card's width, so its text stays the same size: redrawn when that changes.
  let resizing = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizing);
    resizing = setTimeout(() => latest && drawHealth(latest), 100);
  });

  function load() {
    return getJson('api/inventory-overview')
      .then(render)
      .catch((err) => {
        contentEl.innerHTML = loadError('the inventory', err);
      });
  }

  window.PMS.status.onChange(load);
  load();
})();
