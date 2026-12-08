// Home: the numbers and lists that matter today.
(function () {
  'use strict';
  const { parseFolder, STATUS_LABELS, progressBar, projectRow, byFolderTitle, dayNumber, escapeHtml, displayDate, setDateFormat, markdown, status, component, getJson, loadError } = window.PMS;

  const statsEl = document.getElementById('home-stats');
  const contentEl = document.getElementById('content');
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  function stat(label, value, note, options) {
    const { href, alert } = options || {};
    return component('home-stat', { tag: href ? 'a' : 'div', alert, href, label, value, note });
  }

  // A Review or Plan tile. `days` is how many days until it's due, or null if never done.
  function dueStat(label, days, href) {
    if (days === null) return stat(label, 'Due now', 'Not done yet', { href, alert: true });
    if (days < 0) return stat(label, plural(-days, 'day') + ' late', '', { href, alert: true });
    if (days === 0) return stat(label, 'Today', '', { href, alert: true });
    return stat(label, plural(days, 'day'), 'until it is due', { href });
  }

  function whenText(date, today) {
    const days = dayNumber(date) - dayNumber(today);
    if (days === 0) return 'today';
    if (days === 1) return 'tomorrow';
    return days > 0 ? 'in ' + days + ' days' : plural(-days, 'day') + ' ago';
  }

  function taskRow(item, today) {
    const { label, href } = status.itemLink(item);
    return component('home-task', {
      checkbox: item.mark === null ? '' : status.checkbox(item),
      control: item.status ? status.control(item) : '',
      menu: status.rowMenu(item),
      href,
      label,
      text: item.editText ? markdown.inline(item.editText) : '',
      late: item.due.date < today ? 'is-late' : '',
      kind: item.due.kind,
      date: displayDate(item.due.date),
      when: whenText(item.due.date, today),
    });
  }

  function section(title, count, body) {
    return component('home-section', {
      heading: component('section-heading', { title, after: count === null ? '' : component('count', { count }) }),
      body,
    });
  }

  function taskSection(heading, items, today, emptyText) {
    const rows = items.map((item) => taskRow(item, today)).join('');
    return section(heading, items.length, component('card-section', { body: items.length ? component('home-tasks', { items: rows }) : component('empty-text', { message: emptyText }) }));
  }

  function planProject(entry) {
    const name = entry.folder ? component('link', { href: 'project.html?folder=' + encodeURIComponent(entry.folder), label: entry.project }) : escapeHtml(entry.project);
    return component('home-plan-project', { name, items: entry.items.map((text) => component('home-plan-item', { text: markdown.inline(text) })).join('') });
  }

  // An out-of-date plan is still shown, under a reminder to make the next one.
  function planBody(plan) {
    const reminder = plan.current ? '' : component('home-plan-link', { last: plan.date ? 'The last plan was made on ' + displayDate(plan.date) + '. ' : '' });
    if (!plan.date) return reminder;
    return reminder + planOutline(plan);
  }

  function planOutline(plan) {
    if (!plan.entries.length) return component('empty-text', { message: 'The latest plan has nothing in it.' });
    const tentacles = new Map();
    plan.entries.forEach((entry) => {
      if (!tentacles.has(entry.tentacle)) tentacles.set(entry.tentacle, []);
      tentacles.get(entry.tentacle).push(entry);
    });
    return component('home-plan', {
      tentacles: [...tentacles].map(([tentacle, entries]) => component('home-plan-tentacle', { tentacle: tentacle || '', projects: entries.map(planProject).join('') })).join(''),
    });
  }

  function timeframeRow(entry) {
    const p = parseFolder(entry.folder, entry.status);
    return projectRow(p, { label: STATUS_LABELS[p.status], timeframes: entry.timeframes, progress: progressBar(markdown.parseMilestones(entry.content).milestones) });
  }

  // The projects in a timeframe today. With more than one leader in Leaders.csv, they're grouped
  // under each leader's name, A to Z. A tag that isn't in Leaders.csv is its own group, named by
  // the tag; projects with no leader at all come last.
  function prioritiesBody(projects, leaders) {
    const list = (items) => component('project-list', { items: items.map(timeframeRow).join('') });
    if (!projects.length) return component('project-list', { items: component('empty-item', { message: 'No projects are in a timeframe today.' }) });
    if (leaders.length < 2) return list(projects);
    const nameOf = (tag) => (tag ? (leaders.find((l) => l.id.toLowerCase() === tag.toLowerCase()) || { name: tag }).name : '');
    const groups = new Map();
    projects.forEach((p) => {
      const name = nameOf(p.leader);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(p);
    });
    const sortKey = (name) => name.replace(/^#/, '');
    const named = [...groups.keys()].filter(Boolean).sort((a, b) => sortKey(a).localeCompare(sortKey(b), undefined, { sensitivity: 'base' }));
    const order = groups.has('') ? [...named, ''] : named;
    return order.map((name) => component('home-leader-group', { name: name || 'No leader', none: !name, count: groups.get(name).length, list: list(groups.get(name)) })).join('');
  }

  function render(data) {
    const inTimeframe = data.inTimeframe.slice().sort(byFolderTitle);
    // TIMEMANAGEMENT off in Options hides the review and plan cards and the Current plan box.
    const timeManagement = !window.PMS_FEATURES || window.PMS_FEATURES.timeManagement !== false;
    statsEl.innerHTML =
      stat('Scheduled Projects', String(data.inTimeframe.length), 'running today') +
      stat('Open projects', String(data.active)) +
      stat('Inactive projects', String(data.inactive)) +
      (timeManagement ? dueStat('Next review', data.reviewDue, 'weekly-review.html') + dueStat('Next plan', data.planDue, 'weekly-plan.html') : '') +
      stat('Overdue tasks', String(data.overdue.length), '', { alert: data.overdue.length > 0 });
    contentEl.innerHTML = component('home-board', {
      // Written row by row so that the boxes side by side line up.
      sections:
        // The plan and the priorities are usually the longer two, so they share a row.
        (timeManagement ? section('Current plan', null, component('card-section', { body: planBody(data.plan) })) : '') +
        section(
          'Priorities this month',
          data.inTimeframe.length,
          component('card-section', { body: prioritiesBody(inTimeframe, data.leaders || []) })
        ) +
        taskSection('Due in the next 7 days', data.upcoming, data.today, 'Nothing due in the next 7 days.') +
        taskSection('Overdue tasks', data.overdue, data.today, 'Nothing overdue.'),
    });
  }

  function load() {
    return getJson('api/home')
      .then((data) => {
        setDateFormat(data.dateFormat);
        status.setStatuses(data.statuses);
        render(data);
      })
      .catch((err) => {
        contentEl.innerHTML = loadError('Home', err);
      });
  }

  status.onChange(load); // ticking a task off moves it out of these lists
  load();
})();
