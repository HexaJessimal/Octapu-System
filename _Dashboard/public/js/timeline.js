// The Timeline on the Home page: a month-accurate Gantt chart of every project's Active Timeframes.
// A tentacle page has one too, with data-tentacle on its element: only that tentacle's own
// projects, and no event or release lines.
(function () {
  'use strict';
  const { parseFolder, STATUS_LABELS, legendItems, dependencyTitle, dependencyHref, markdown: md, status, component, getJson, loadError } = window.PMS;

  const contentEl = document.getElementById('timeline');
  if (!contentEl) return;
  const tentacle = contentEl.dataset.tentacle || '';
  const LINE_KINDS = ['deadlines', 'bookings', 'releases'];
  // Events and releases are left off while EVENTS or CATALOGS is switched off in Options.
  const features = Object.assign({ events: true, catalogs: true }, window.PMS_FEATURES);
  const SWITCHED_OFF = [].concat(features.events ? [] : ['deadlines', 'bookings'], features.catalogs ? [] : ['releases']);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // The same states and colours as the milestone progress bar.
  const STATE_COLOURS = { done: 'var(--complete)', partial: 'var(--caution)', todo: 'var(--pending)', none: 'var(--alert)' };

  // Grades the bar through the project's milestones, left to right. A bar for a project
  // with no milestones keeps the plain bar colour.
  function barBackground(milestones) {
    if (!milestones.length) return 'var(--surface-raised)';
    const colours = milestones.map((m) => STATE_COLOURS[m.state]);
    if (colours.length === 1) return colours[0];
    const stops = colours.map((c, i) => c + ' ' + (((i + 0.5) / colours.length) * 100).toFixed(1) + '%');
    return 'linear-gradient(to right, ' + stops.join(', ') + ')';
  }

  function progressText(milestones) {
    if (!milestones.length) return 'N/A';
    return milestones.filter((m) => m.state === 'done').length + ' of ' + milestones.length + ' milestones complete';
  }

  // Months are numbered continuously so ranges can cross years.
  const yearOf = (i) => Math.floor(i / 12);
  const monthOf = (i) => i % 12;
  const shortMonth = (i) => MONTHS[monthOf(i)] + ' ' + String(yearOf(i)).slice(-2);

  function barLabel(bar) {
    return bar.first === bar.last ? shortMonth(bar.first) : shortMonth(bar.first) + ' – ' + shortMonth(bar.last);
  }

  // Overlapping timeframes in one project stack onto separate lanes.
  function assignLanes(bars) {
    const laneEnds = [];
    return bars
      .slice()
      .sort((a, b) => a.first - b.first || a.last - b.last)
      .map((bar) => {
        let lane = laneEnds.findIndex((end) => end < bar.first);
        if (lane === -1) lane = laneEnds.length;
        laneEnds[lane] = bar.last;
        return Object.assign({}, bar, { lane });
      });
  }

  function headerRows(start, end, now) {
    let years = '';
    let months = '';
    for (let i = start; i <= end; ) {
      const span = Math.min(12 - monthOf(i), end - i + 1);
      years += component('gantt-year', { span, year: yearOf(i) });
      i += span;
    }
    for (let i = start; i <= end; i++) {
      months += component('gantt-month', { now: i === now, name: MONTHS[monthOf(i)] });
    }
    return component('gantt-head', { cells: years }) + component('gantt-head', { cells: months });
  }

  function projectRow(row, index, start, end, now) {
    const { archive } = row;
    const archived = row.kind === 'archive';
    // A Date Closed archives a project whatever its folder is called.
    const info = archive ? { title: archive.title, status: 'archived' } : Object.assign(parseFolder(row.folder, row.status), archived ? { status: 'archived' } : {});
    const href = archive ? dependencyHref(row.folder) : 'project.html?folder=' + encodeURIComponent(row.folder) + '&file=' + encodeURIComponent(row.file);
    const bars = assignLanes(row.bars);
    const lanes = Math.max(...bars.map((b) => b.lane)) + 1;
    const column = (i) => i - start + 2; // column 1 holds the project name
    const milestones = md.parseMilestones(row.content).milestones;
    // A timeframe limited to some milestones is coloured, and described, by those alone.
    const key = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();
    const covered = (bar) => (bar.milestones ? milestones.filter((m) => bar.milestones.some((name) => key(name) === key(m.title))) : milestones);
    // An archived project is finished, so it takes the complete colour.
    const backgroundOf = (bar) => (archived ? STATE_COLOURS.done : barBackground(covered(bar)));
    // A bar drawn wholly in the complete colour, so every arrow leaving it shows as met.
    const isComplete = (bar) => archived || (covered(bar).length > 0 && covered(bar).every((m) => m.state === 'done'));
    const summaryOf = (bar) => (archived ? 'archived' : (bar.milestones ? bar.milestones.join(', ') + ': ' : '') + progressText(covered(bar)));
    // An arrow for a dependency on the whole project leaves its last bar. drawArrows chooses
    // the others from each bar's dates and milestones.
    const lastBar = bars.reduce((a, b) => (b.last > a.last ? b : a));
    const dependsOn = row.dependencies.length
      ? ' · depends on ' + row.dependencies.map((d) => dependencyTitle(d.target) + (d.milestones ? ' (' + d.milestones.join('; ') + ')' : '')).join(', ')
      : '';
    return component('gantt-project', {
      index,
      lanes,
      href,
      title: info.title,
      pill: component('pill', { status: info.status, label: STATUS_LABELS[info.status] }),
      now: now >= start && now <= end ? component('gantt-now', { column: column(now), lanes }) : '',
      // Bars come in date order, which is the order their arrows join them in.
      bars: bars
        .map((bar, order) =>
          component('gantt-bar', {
            order,
            href,
            detail: info.title + ': ' + window.PMS.displayDates(bar.raw) + ' (' + summaryOf(bar) + ')' + dependsOn,
            // Its card, and for a project that isn't archived what its edit form needs.
            card: addCard(
              component('gantt-card-bar', {
                title: info.title,
                dates: window.PMS.displayDates(bar.raw),
                summary: summaryOf(bar),
                depends: dependsOn.replace(/^ · /, ''),
                editable: !archived,
                href,
                link: archive ? 'Open in the Archive Index' : 'Open project',
              }),
              archived ? null : { folder: row.folder, file: row.file, index: bar.index, entry: bar.entry, milestones: milestones.map((m) => ({ title: m.title })) }
            ),
            isLast: bar === lastBar,
            start: bar.start,
            end: bar.end,
            milestones: bar.milestones ? bar.milestones.join(';') : '',
            folder: row.folder,
            background: backgroundOf(bar),
            complete: isComplete(bar),
            from: column(bar.first),
            to: column(bar.last) + 1,
            lane: bar.lane + 1,
            label: barLabel(bar),
          })
        )
        .join(''),
    });
  }

  // The route from the end of one bar to the start of another, always arriving rightwards.
  function arrowPath(x1, y1, x2, y2) {
    const clearance = 9;
    // Two timeframes next to each other in one lane: a short straight join.
    if (y1 === y2 && x2 >= x1) return 'M' + x1 + ' ' + y1 + 'H' + Math.max(x2, x1 + 1);
    if (x2 - x1 >= clearance * 2) {
      const bend = x2 - clearance;
      return 'M' + x1 + ' ' + y1 + 'H' + bend + 'V' + y2 + 'H' + x2;
    }
    // The dependent project starts before its parent ends, so the line doubles back.
    const middle = (y1 + y2) / 2;
    return 'M' + x1 + ' ' + y1 + 'H' + (x1 + clearance) + 'V' + middle + 'H' + (x2 - clearance) + 'V' + y2 + 'H' + x2;
  }

  // Lines are measured from the rendered bars, so they follow the layout at any width.
  function drawArrows(rows) {
    const gantt = contentEl.querySelector('.gantt');
    if (!gantt) return;
    const previous = gantt.querySelector('.gantt-arrows');
    if (previous) previous.remove();

    const ends = new Map();
    const barsOf = new Map(); // each project's bars, in date order
    Array.from(gantt.querySelectorAll('.gantt-project:not([hidden]) .gantt-bar')).forEach((bar) => {
      if (bar.dataset.endOf) ends.set(bar.dataset.endOf, bar);
      if (!barsOf.has(bar.dataset.barOf)) barsOf.set(bar.dataset.barOf, []);
      barsOf.get(bar.dataset.barOf).push(bar);
    });
    barsOf.forEach((list) => list.sort((a, b) => a.dataset.order - b.dataset.order));
    // Where a dependency's arrow leaves. On the whole project, its last bar. On some of its
    // milestones, the bar ending last of those that name one of them, or failing that of those
    // covering the whole project (no milestones named), or none at all.
    const departureBar = (dependency) => {
      if (!dependency.milestones) return ends.get(dependency.target) || null;
      const bars = barsOf.get(dependency.target) || [];
      const names = bars.filter((bar) => bar.dataset.milestones.split(';').some((m) => dependency.milestones.some((name) => milestoneKey(name) === milestoneKey(m))));
      const candidates = names.length ? names : bars.filter((bar) => !bar.dataset.milestones);
      return candidates.reduce((last, bar) => (!last || bar.dataset.end > last.dataset.end ? bar : last), null);
    };
    // A dependent project's arrow arrives at its first timeframe starting on or after the day
    // its arrow leaves from ends. Only if it has none does it go to one starting earlier, the
    // latest of those. Dates are YYYY-MM-DD, so they compare as text.
    const arrivalBar = (row, from) => {
      const own = barsOf.get(row.folder) || [];
      const after = own.find((bar) => bar.dataset.start >= from.dataset.end);
      return after || own.filter((bar) => bar.dataset.start < from.dataset.end).pop() || null;
    };

    const box = gantt.getBoundingClientRect();
    const middle = (rect) => rect.top + rect.height / 2 - box.top;
    // An arrow is met when what it waits for is finished, or when the bar it leaves is complete.
    const join = (fromBar, toBar, met) => {
      const from = fromBar.getBoundingClientRect();
      const to = toBar.getBoundingClientRect();
      return component('gantt-arrow-path', {
        met: met || 'complete' in fromBar.dataset,
        from: fromBar.dataset.card,
        to: toBar.dataset.card,
        route: arrowPath(from.right - box.left, middle(from), to.left - box.left, middle(to)),
      });
    };
    const rowOf = new Map(rows.map((row) => [row.folder, row]));
    const paths = rows.flatMap((row) =>
      row.dependencies.flatMap((dependency) => {
        const from = departureBar(dependency);
        const to = from && arrivalBar(row, from);
        return to ? [join(from, to, dependencyMet(rowOf.get(dependency.target), dependency.milestones))] : [];
      })
    );
    // A project with more than one timeframe has each joined to the next, whatever it depends on.
    Array.from(gantt.querySelectorAll('.gantt-project:not([hidden])')).forEach((project) => {
      const own = Array.from(project.querySelectorAll('.gantt-bar[data-order]')).sort((a, b) => a.dataset.order - b.dataset.order);
      for (let i = 1; i < own.length; i++) paths.push(join(own[i - 1], own[i]));
    });
    if (!paths.length) return;

    gantt.insertAdjacentHTML('beforeend', component('gantt-arrows', { width: box.width, height: box.height, paths: paths.join('') }));
  }

  let drawnRows = [];

  // Milestone names match whatever their case and spacing, as in timeframes.
  const milestoneKey = (name) => String(name).trim().replace(/\s+/g, ' ').toLowerCase();

  // Whether what a dependency waits for is finished: an archived project, or every milestone
  // it names complete, or every milestone of the project (it must have some) when it names none.
  function dependencyMet(target, names) {
    if (!target) return false;
    if (target.kind === 'archive') return true;
    const milestones = md.parseMilestones(target.content).milestones;
    if (!names) return milestones.length > 0 && milestones.every((m) => m.state === 'done');
    return names.every((name) => milestones.some((m) => milestoneKey(m.title) === milestoneKey(name) && m.state === 'done'));
  }

  // A timeframe's first and last days as YYYY-MM-DD, for choosing where an arrow arrives.
  function barDays(raw) {
    const days = String(raw).match(/\d{4}-\d{2}-\d{2}/g) || [];
    return { start: days[0] || '', end: days[days.length - 1] || '' };
  }

  // Puts each project directly below the first of its dependencies that's on the chart,
  // keeping date order otherwise.
  function orderByDependency(byDate) {
    const onChart = new Set(byDate.map((row) => row.folder));
    const parentOf = (row) => (row.dependencies.find((d) => onChart.has(d.target)) || {}).target;
    const placed = new Set();
    const ordered = [];
    const place = (row) => {
      if (placed.has(row.folder)) return;
      placed.add(row.folder);
      ordered.push(row);
      byDate.filter((child) => parentOf(child) === row.folder).forEach(place);
    };
    byDate.filter((row) => !parentOf(row)).forEach(place);
    byDate.forEach(place); // only reaches anything if a hand-edited file made a loop
    return ordered;
  }

  function warnings(data) {
    const bad = data.filter((row) => row.invalid.length);
    if (!bad.length) return '';
    const items = bad.map((row) =>
      component('gantt-warning-item', {
        title: dependencyTitle(row.folder),
        values: row.invalid.map((value) => component('gantt-warning-value', { value })).join(', '),
      })
    );
    return component('gantt-warning', { items: items.join('') });
  }

  // ---------- which rows are shown ----------

  // Archived projects only come from the server while SHOWARCHIVED is on, so only then is
  // there anything for the Archive box to hide. The last three are lines rather than rows.
  const KINDS = [
    { kind: 'active', label: 'Active' },
    { kind: 'inactive', label: 'Inactive' },
    { kind: 'archive', label: 'Archive' },
    { kind: 'deadlines', label: 'Deadlines' },
    { kind: 'bookings', label: 'Bookings' },
    { kind: 'releases', label: 'Releases' },
  ].filter(({ kind }) => (kind !== 'archive' || window.PMS_SHOW_ARCHIVED) && !(tentacle && LINE_KINDS.includes(kind)) && !SWITCHED_OFF.includes(kind));
  const HIDDEN_KEY = 'pms.timeline.hidden';
  function readHidden() {
    try {
      const saved = JSON.parse(localStorage.getItem(HIDDEN_KEY));
      return Array.isArray(saved) ? saved : [];
    } catch (_) {
      return [];
    }
  }
  const hidden = new Set(readHidden());

  function saveHidden() {
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
    } catch (_) {
      /* storage unavailable: the choice lasts until the page is left */
    }
  }

  // Grouping the projects by the tentacles at one level, on the Dashboard: '' for none, or the
  // level, 0 being the top-level tentacles. A tentacle page's Timeline has only one tentacle,
  // so it has no dropdown. Kept in this browser; 'pms.timeline.grouped' was the tick box it
  // replaced, which grouped by the top level.
  const GROUP_LEVELS = [['', 'None'], ['0', 'Parent'], ['1', 'Child'], ['2', 'Grandchild']];
  const GROUP_KEY = 'pms.timeline.groupBy';
  let groupBy = (() => {
    if (tentacle) return '';
    try {
      const saved = localStorage.getItem(GROUP_KEY);
      if (saved === null) return localStorage.getItem('pms.timeline.grouped') === 'true' ? '0' : '';
      return GROUP_LEVELS.some(([value]) => value === saved) ? saved : '';
    } catch (_) {
      return '';
    }
  })();
  const groupSelect = () =>
    tentacle
      ? ''
      : component('gantt-group-by', {
          options: GROUP_LEVELS.map(([value, label]) => component('option', { value, label, selected: value === groupBy })).join(''),
        });

  const toggles = () =>
    component('gantt-toggles', {
      boxes:
        KINDS.map(({ kind, label }) => {
          const on = !hidden.has(kind);
          return component('gantt-toggle', { kind, label, on, checked: String(on) });
        }).join(''),
      group: groupSelect(),
      zooms: ZOOMS.map((months) => component('gantt-zoom', { months, pressed: String(months === zoom) })).join(''),
    });

  // ---------- zoom, and which rows are near the months on screen ----------

  // How many months fit across the chart. The choice is kept in this browser.
  const ZOOMS = [3, 6, 12];
  const ZOOM_KEY = 'pms.timeline.zoom';
  const MIN_MONTH_WIDTH = 20; // px, so a very narrow screen still shows something
  const NEARBY_MONTHS = 2; // a row stays while a timeframe is this close to the months shown
  let zoom = (() => {
    try {
      const saved = Number(localStorage.getItem(ZOOM_KEY));
      return ZOOMS.includes(saved) ? saved : 6;
    } catch (_) {
      return 6;
    }
  })();

  let chart = null; // { start, monthWidth } for the chart on screen

  const scrollerEl = () => document.getElementById('gantt-scroll');
  const labelWidth = (scroller) => {
    const label = scroller.querySelector('.gantt-label');
    return label ? label.offsetWidth : 0;
  };

  // Sets the month width so that `zoom` months fill the space beside the names.
  function applyZoom() {
    const scroller = scrollerEl();
    if (!scroller || !chart) return;
    chart.monthWidth = Math.max(MIN_MONTH_WIDTH, (scroller.clientWidth - labelWidth(scroller)) / zoom);
    scroller.querySelector('.gantt').style.setProperty('--gantt-month', chart.monthWidth + 'px');
  }

  // The first month on screen, counted like the bars' months, with a fraction for a month
  // partly scrolled past.
  function firstShownMonth() {
    const scroller = scrollerEl();
    return scroller && chart ? chart.start + scroller.scrollLeft / chart.monthWidth : null;
  }

  function scrollToMonth(month) {
    const scroller = scrollerEl();
    if (scroller && chart) scroller.scrollLeft = Math.max(0, (month - chart.start) * chart.monthWidth);
  }

  // Hides each row with no timeframe within NEARBY_MONTHS of the months on screen, so the
  // chart only grows as tall as the stretch of time being looked at.
  function showNearbyRows() {
    const scroller = scrollerEl();
    if (!scroller || !chart) return;
    const first = Math.floor(firstShownMonth()) - NEARBY_MONTHS;
    const last = Math.ceil(firstShownMonth() + (scroller.clientWidth - labelWidth(scroller)) / chart.monthWidth) + NEARBY_MONTHS;
    let shown = 0;
    scroller.querySelectorAll('.gantt-project').forEach((el) => {
      const row = drawnRows[Number(el.dataset.row)];
      const near = showEverything || row.bars.some((bar) => bar.last >= first && bar.first <= last);
      el.hidden = !near;
      if (near) shown++;
    });
    // A group's heading goes with its projects: hidden when none of them are showing.
    scroller.querySelectorAll('.gantt-group').forEach((heading) => {
      let next = heading.nextElementSibling;
      let any = false;
      for (; next && next.classList.contains('gantt-project'); next = next.nextElementSibling) any = any || !next.hidden;
      heading.hidden = !any;
    });
    document.getElementById('gantt-none').hidden = shown > 0 || !drawnRows.length;
    drawArrows(drawnRows);
  }

  // ---------- the chart's height ----------

  // Dragging the handle under the chart sets how tall it can grow before it scrolls. Kept in
  // this browser, separately for a tentacle page; double-click the handle to go back to 12 rows.
  const HEIGHT_KEY = 'pms.timeline.height' + (tentacle ? '.tentacle' : '');
  const MIN_HEIGHT = 150; // px: the headings and a few rows
  const HEIGHT_STEP = 35; // px: one row, for the arrow keys
  let height = (() => {
    try {
      const saved = Number(localStorage.getItem(HEIGHT_KEY));
      return saved >= MIN_HEIGHT ? saved : null;
    } catch (_) {
      return null;
    }
  })();

  function applyHeight() {
    const scroller = scrollerEl();
    if (!scroller) return;
    if (height === null) scroller.style.removeProperty('--gantt-height');
    else scroller.style.setProperty('--gantt-height', height + 'px');
  }

  function setHeight(px) {
    height = px === null ? null : Math.max(MIN_HEIGHT, Math.round(px));
    applyHeight();
    try {
      if (height === null) localStorage.removeItem(HEIGHT_KEY);
      else localStorage.setItem(HEIGHT_KEY, String(height));
    } catch (_) {
      /* storage unavailable: the height lasts until the page is left */
    }
  }

  // The pointer's movement is added to the height the chart had when the drag began.
  contentEl.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('[data-gantt-resize]');
    if (!handle || e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = scrollerEl().getBoundingClientRect().height;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('is-dragging');
    const move = (ev) => setHeight(startHeight + ev.clientY - startY);
    const stop = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      handle.classList.remove('is-dragging');
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  });

  contentEl.addEventListener('dblclick', (e) => {
    if (e.target.closest('[data-gantt-resize]')) setHeight(null);
  });

  // Up and Down on a focused handle make the chart a row shorter or taller.
  contentEl.addEventListener('keydown', (e) => {
    if (!e.target.closest('[data-gantt-resize]') || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    setHeight(scrollerEl().getBoundingClientRect().height + (e.key === 'ArrowDown' ? HEIGHT_STEP : -HEIGHT_STEP));
  });

  // Generate report copies the chart as it looks, so it asks for every row (and its arrows)
  // while it makes the copy, then for the usual view again.
  let showEverything = false;
  window.addEventListener('pms:report-start', () => {
    showEverything = true;
    showNearbyRows();
  });
  window.addEventListener('pms:report-end', () => {
    showEverything = false;
    showNearbyRows();
  });

  let pending = false;
  function onScroll() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      showNearbyRows();
    });
  }

  // A new width keeps the same month at the left edge.
  window.addEventListener('resize', () => {
    const first = firstShownMonth();
    applyZoom();
    if (first !== null) scrollToMonth(first);
    showNearbyRows();
  });

  // ---------- event and release lines ----------

  // Where a YYYY-MM-DD date falls, in months from the chart's first month: its month, plus
  // how far through that month it is. `after` places it at the end of the day instead.
  function monthPosition(date, start, after) {
    const [y, m, d] = date.split('-').map(Number);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return y * 12 + m - 1 - start + (d - (after ? 0 : 1)) / days;
  }

  const monthOfDate = (date) => {
    const [y, m] = date.split('-').map(Number);
    return y * 12 + m - 1;
  };

  // A cyan line at each application deadline still to meet (a Proposed event's), and a line at
  // each event, or a band with a line at each end for an event of several days: purple once
  // it's Booked, and grey while Proposed or Applied. Declined events aren't sent.
  function eventMarks(events, start) {
    const show = window.PMS.displayDate;
    // Each line's card links to the event on the Events page.
    const eventCard = (e, kind, label, dates) =>
      addCard(component('gantt-card-event', { title: e.title, kind, label, dates, href: 'networking.html?page=events#' + encodeURIComponent(e.title) }));
    return events
      .flatMap((e) => {
        const marks = [];
        const kind = e.booked ? 'event' : 'unbooked';
        const label = e.booked ? 'Booked event' : e.progress === 'applied' ? 'Event, applied for' : 'Event, proposed';
        if (e.deadline && !hidden.has('deadlines')) marks.push(component('gantt-mark', { kind: 'deadline', at: monthPosition(e.deadline, start).toFixed(4), card: eventCard(e, 'deadline', 'Application deadline', show(e.deadline)) }));
        if (hidden.has('bookings')) return marks;
        if (e.start && e.end !== e.start) {
          marks.push(component('gantt-span', { kind, from: monthPosition(e.start, start).toFixed(4), to: monthPosition(e.end, start, true).toFixed(4), card: eventCard(e, kind, label, show(e.start) + ' – ' + show(e.end)) }));
        } else if (e.start) {
          marks.push(component('gantt-mark', { kind, at: monthPosition(e.start, start).toFixed(4), card: eventCard(e, kind, label, show(e.start)) }));
        }
        return marks;
      })
      .join('');
  }

  // A white line on each catalog release's day, whose card shows its cover and links to its record.
  function releaseMarks(releases, start) {
    return releases
      .map((r) =>
        component('gantt-release', {
          at: monthPosition(r.date, start).toFixed(4),
          card: addCard(
            component('gantt-card-release', {
              title: r.title,
              date: window.PMS.displayDate(r.date),
              catalog: r.catalog,
              image: r.image,
              href: 'catalog.html?file=' + encodeURIComponent(r.file) + '&id=' + encodeURIComponent(r.id),
            })
          ),
        })
      )
      .join('');
  }

  let lastData = null;

  // Each hover card's markup, by its element's data-card, and for a timeframe what its edit
  // form needs. Rebuilt with every render.
  let cards = [];
  const addCard = (html, edit = null) => cards.push({ html, edit }) - 1;

  // The project rows, each group's after its heading when grouped, in its tentacle's level
  // colour. Rows are numbered across the groups, as `data-row` indexes `drawnRows`.
  function projectRows(groups, start, end, now) {
    let index = 0;
    const heading = (g) =>
      component('gantt-group', { name: g.tentacle ? g.tentacle.name : 'Other', level: g.tentacle ? (g.tentacle.level > 2 ? 'deep' : g.tentacle.level) : 'deep' });
    return groups
      .map((g) => (groupBy !== '' ? heading(g) : '') + g.rows.map((row) => projectRow(row, index++, start, end, now)).join(''))
      .join('');
  }

  // The tentacle a row is grouped under at `level`: its own tentacle's ancestor at that level,
  // or its own tentacle if that's higher up, or null (Other) if its tentacle isn't known.
  const groupOf = (row, level) => (row.chain ? row.chain[Math.min(level, row.chain.length - 1)] : null);

  function render(data) {
    lastData = data;
    cards = [];
    const shownRows = data.rows.filter((row) => !hidden.has(row.kind));
    const byDate = shownRows
      .filter((row) => row.ranges.length)
      .map((row) =>
        Object.assign({}, row, {
          bars: row.ranges.map((r) => Object.assign({ raw: r.dates || r.raw, entry: r.raw, index: r.index, milestones: r.milestones, first: r.first, last: r.last }, barDays(r.dates || r.raw))),
        })
      )
      .map((row) => Object.assign(row, { earliest: Math.min(...row.bars.map((b) => b.first)) }))
      .sort((a, b) => a.earliest - b.earliest);
    // Grouped, the projects under each tentacle at the chosen level come together, in the
    // menu's tentacle order, with any whose tentacle isn't known last. Each group keeps the
    // usual order within it.
    const tree = data.groups || [];
    const level = Number(groupBy);
    const known = (id) => tree.some((t) => t.id === id);
    const groups =
      groupBy !== ''
        ? [...tree, null]
            .map((t) => ({ tentacle: t, rows: orderByDependency(byDate.filter((row) => (t ? groupOf(row, level) === t.id : !known(groupOf(row, level))))) }))
            .filter((g) => g.rows.length)
        : [{ tentacle: null, rows: orderByDependency(byDate) }];
    const rows = groups.flatMap((g) => g.rows);
    const events = data.events || [];
    const releases = hidden.has('releases') ? [] : data.releases || [];

    if (!rows.length && !events.length && !releases.length) {
      contentEl.innerHTML = toggles() + component('gantt-empty', { warnings: warnings(shownRows) });
      return;
    }

    const today = new Date();
    const now = today.getFullYear() * 12 + today.getMonth();
    const allBars = rows.flatMap((row) => row.bars);
    const eventMonths = events.flatMap((e) => [e.start, e.end, e.deadline].filter(Boolean)).concat(releases.map((r) => r.date)).map(monthOfDate);
    const start = Math.min(now, ...allBars.map((b) => b.first), ...eventMonths) - 1;
    const end = Math.max(now, ...allBars.map((b) => b.last), ...eventMonths) + 1;

    const previous = scrollerEl();
    const keptMonth = previous ? firstShownMonth() : null;
    const keptTop = previous ? previous.scrollTop : 0;

    const legend = [
      legendItems(),
      component('legend-no-milestones'),
      rows.some((row) => row.kind === 'archive') ? component('legend-archived') : '',
      rows.some((row) => row.dependencies.length) ? component('legend-depends') : '',
      ...(tentacle
        ? []
        : [
            ...(features.events
              ? [
                  component('legend-line', { kind: 'deadline', label: 'Application deadline' }),
                  component('legend-line', { kind: 'event', label: 'Booked event' }),
                  component('legend-line', { kind: 'unbooked', label: 'Event not booked' }),
                ]
              : []),
            features.catalogs ? component('legend-line', { kind: 'release', label: 'Release' }) : '',
          ]),
    ];
    contentEl.innerHTML =
      toggles() +
      component('gantt-chart', {
        warnings: warnings(shownRows),
        months: end - start + 1,
        rows: headerRows(start, end, now) + projectRows(groups, start, end, now),
        marks: eventMarks(events, start) + releaseMarks(releases, start),
        legend: component('legend', { items: legend.join('') }),
      });

    drawnRows = rows;
    chart = { start, monthWidth: 0 };
    applyHeight();
    applyZoom();

    // Opens with the month before this one at the left, and stays where it was on a refresh.
    const scroller = scrollerEl();
    scrollToMonth(keptMonth !== null ? keptMonth : now - 1);
    scroller.scrollTop = keptTop;
    scroller.addEventListener('scroll', onScroll);
    showNearbyRows();
  }

  contentEl.addEventListener('click', (e) => {
    const zoomChip = e.target.closest('[data-timeline-zoom]');
    if (zoomChip && lastData) {
      zoom = Number(zoomChip.dataset.timelineZoom);
      try {
        localStorage.setItem(ZOOM_KEY, String(zoom));
      } catch (_) {
        /* storage unavailable: the zoom lasts until the page is left */
      }
      render(lastData); // keeps the same month at the left edge
      return;
    }
    const box = e.target.closest('[data-timeline-kind]');
    if (!box || !lastData) return;
    const { timelineKind: kind } = box.dataset;
    if (hidden.has(kind)) hidden.delete(kind);
    else hidden.add(kind);
    saveHidden();
    render(lastData);
  });

  contentEl.addEventListener('change', (e) => {
    const select = e.target.closest('[data-timeline-group]');
    if (!select || !lastData) return;
    groupBy = select.value;
    try {
      localStorage.setItem(GROUP_KEY, groupBy);
    } catch (_) {
      /* storage unavailable: the grouping lasts until the page is left */
    }
    render(lastData);
  });

  // ---------- hover cards, and changing a timeframe ----------

  // One card at a time, beside whatever the pointer or keyboard is on. It stays while the
  // pointer moves onto it, so its link can be followed, and goes a moment after it leaves.
  let cardEl = null;
  let hiding = 0;
  const cardTarget = (el) => (el && el.closest ? el.closest('[data-card]') : null);

  function showCard(target, x, y) {
    const card = cards[Number(target.dataset.card)];
    if (!card) return;
    clearTimeout(hiding);
    if (!cardEl) {
      cardEl = window.PMS.element('gantt-card');
      document.body.appendChild(cardEl);
      cardEl.addEventListener('mouseenter', () => clearTimeout(hiding));
      cardEl.addEventListener('mouseleave', hideCard);
    }
    cardEl.innerHTML = card.html;
    cardEl.hidden = false;
    // Below and to the right of the pointer (or of the bar, for the keyboard), kept on screen.
    const edge = 8;
    const box = cardEl.getBoundingClientRect();
    const left = x + 14 + box.width + edge > window.innerWidth ? x - 14 - box.width : x + 14;
    const top = y + 14 + box.height + edge > window.innerHeight ? y - 14 - box.height : y + 14;
    cardEl.style.setProperty('--card-left', Math.max(edge, left) + 'px');
    cardEl.style.setProperty('--card-top', Math.max(edge, top) + 'px');
  }

  function hideCard() {
    clearTimeout(hiding);
    hiding = setTimeout(() => {
      if (cardEl) cardEl.hidden = true;
    }, 250);
  }

  // ---------- a hovered timeframe's arrows ----------

  // Pointing at a timeframe hides every arrow but those joining it, and those joining the bars
  // they lead to or from, so its own dependencies stand out from the rest.
  function showArrowsOf(bar) {
    const paths = Array.from(contentEl.querySelectorAll('.gantt-arrows > path'));
    const key = bar.dataset.card;
    const touches = (path, card) => path.dataset.from === card || path.dataset.to === card;
    const near = new Set([key]);
    paths.filter((path) => touches(path, key)).forEach((path) => near.add(path.dataset.from).add(path.dataset.to));
    paths.forEach((path) => path.classList.toggle('is-hidden', ![...near].some((card) => touches(path, card))));
  }

  function showAllArrows() {
    contentEl.querySelectorAll('.gantt-arrows > path.is-hidden').forEach((path) => path.classList.remove('is-hidden'));
  }

  const barOf = (el) => (el && el.closest ? el.closest('.gantt-bar') : null);

  contentEl.addEventListener('mouseover', (e) => {
    const target = cardTarget(e.target);
    if (target && cardTarget(e.relatedTarget) !== target) showCard(target, e.clientX, e.clientY);
    const bar = barOf(e.target);
    if (bar && barOf(e.relatedTarget) !== bar) showArrowsOf(bar);
  });
  contentEl.addEventListener('mouseout', (e) => {
    const target = cardTarget(e.target);
    if (target && cardTarget(e.relatedTarget) !== target) hideCard();
    const bar = barOf(e.target);
    if (bar && barOf(e.relatedTarget) !== bar) showAllArrows();
  });
  contentEl.addEventListener('focusin', (e) => {
    const target = cardTarget(e.target);
    if (!target) return;
    const r = target.getBoundingClientRect();
    showCard(target, r.left, r.bottom);
    if (barOf(target)) showArrowsOf(barOf(target));
  });
  contentEl.addEventListener('focusout', (e) => {
    if (cardTarget(e.target)) hideCard();
    if (barOf(e.target)) showAllArrows();
  });

  // A click on a project's timeframe opens its edit form, as the pencil beside it on the
  // project page does; an archived project's still goes to it.
  contentEl.addEventListener('click', (e) => {
    const bar = e.target.closest('.gantt-bar[data-card]');
    const card = bar && cards[Number(bar.dataset.card)];
    if (!card || !card.edit) return;
    e.preventDefault();
    if (cardEl) cardEl.hidden = true;
    status.editTimeframe(bar, card.edit);
  });

  function load() {
    return getJson('api/timeline' + (tentacle ? '?tentacle=' + encodeURIComponent(tentacle) : ''))
      .then((data) => {
        window.PMS.setDateFormat(data.dateFormat);
        render(data);
      })
      .catch((err) => {
        contentEl.innerHTML = loadError('the timeline', err);
      });
  }

  status.onChange(load); // ticking a task off changes a project's milestone colours
  load();
})();
