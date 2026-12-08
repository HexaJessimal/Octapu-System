// Small, dependency-free markdown renderer plus Octapu System parsers.
// Everything is HTML-escaped before formatting, so file content can never inject markup.
(function (global) {
  'use strict';

  // ---------- helpers ----------

  // Apostrophes stay as they are, so the patterns below can match plain text.
  const esc = (s) => global.PMS.escapeHtml(s).replace(/&#39;/g, "'");
  const component = (name, data) => global.PMS.component(name, data);
  const rules = global.PMS.rules;
  const { indentOf, isCancelled } = rules;

  function normalise(md) {
    return String(md || '').replace(/\r\n?/g, '\n');
  }

  const RE = {
    fence: /^\s*(```|~~~)(.*)$/,
    heading: /^(#{1,6})\s+(.*?)\s*#*\s*$/,
    hr: /^\s{0,3}([-*_])(\s*\1){2,}\s*$/,
    quote: /^\s{0,3}>\s?(.*)$/,
    item: /^(\s*)([-*+]|\d+[.)])\s+(.*)$/,
    task: /^\[([ xX/-])\]\s*(.*)$/,
    meta: /^(CLOSED|SCHEDULED|DEADLINE|CREATED):/,
    field: /^\*\*([^*]+)\*\*\s*:\s*(.*)$/,
    namedField: /^\*\*\s*(project type|(?:date\s+)?created):\*\*\s*(.*)$/i,
  };

  function isBlockStart(line) {
    return RE.fence.test(line) || RE.heading.test(line) || RE.hr.test(line) || RE.quote.test(line) || RE.item.test(line);
  }

  function safeUrl(url) {
    const u = url.trim();
    if (/^(https?:|mailto:)/i.test(u) || /^[#/.]/.test(u) || !/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
    return '#';
  }

  // ---------- inline ----------

  // The markdown files [[references]] can link to, by their name in lowercase, and the page
  // each opens.
  const LINKABLE_FILES = { contacts: 'contacts', events: 'events' };
  let currentNetworkingPage = null; // which file a [[#heading]] with no file name is in
  // Where [[IMAGE#...]] pictures come from: the entity's own _Images, or the main folder's for
  // the Help Guide (setImageBase).
  let imageBase = 'images/';

  const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

  // A link for [[File#Heading|Label]], or null if it points somewhere that isn't supported.
  // `body` has already been escaped.
  function wikiLink(body) {
    const m = body.match(/^([^#|]*)(?:#([^|]*))?(?:\|(.*))?$/);
    if (!m) return null;
    if (m[1].trim() === 'IMAGE' && m[2] && m[2].trim()) {
      const src = unescape(m[2].trim()).split('/').map(encodeURIComponent).join('/');
      return component('md-image', { src: imageBase + src, alt: m[3] ? m[3].trim() : m[2].trim() });
    }
    const file = m[1].trim().replace(/\.md$/i, '').toLowerCase();
    const heading = (m[2] || '').trim();
    const page = file ? (Object.hasOwn(LINKABLE_FILES, file) ? LINKABLE_FILES[file] : null) : heading && currentNetworkingPage;
    // A project's name ("TENTACLEID Title") goes to that project. It's checked before tentacles, as
    // it starts with one. The lists come from the api/tags.js script each page loads.
    const name = unescape(m[1]).trim().replace(/\s+/g, ' ').toLowerCase();
    const project = !page && name ? (global.PMS_PROJECTS || {})[name] : null;
    // Anything else starting with a tentacle's id goes to that tentacle's page.
    const firstWord = unescape(m[1].trim().split(/\s+/)[0]);
    const tentacle = !page && !project && (global.PMS_TENTACLE_IDS || []).includes(firstWord) ? firstWord : null;
    if (!page && !project && !tentacle) return null;
    const hash = heading ? '#' + encodeURIComponent(unescape(heading)) : '';
    const target = page ? 'networking.html?page=' + page : project ? 'project.html?folder=' + encodeURIComponent(project) : 'tentacle.html?id=' + encodeURIComponent(tentacle);
    const href = target + hash;
    return component('md-wikilink', { href, label: m[3] ? m[3].trim() : heading || m[1].trim() });
  }

  // `status` ({ name, html }) swaps the leading status keyword for ready-made HTML.
  function inline(text, status) {
    const stash = [];
    const hold = (html) => '\u0000' + (stash.push(html) - 1) + '\u0000';

    let s = esc(text);

    // code spans
    s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, __, code) => hold(component('md-code', { code: code.trim() })));
    // [[references]] to a heading in another file
    s = s.replace(/\[\[([^[\]]+)\]\]/g, (all, body) => {
      const link = wikiLink(body);
      return link ? hold(link) : all;
    });
    // [text](url)
    s = s.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_, label, url) =>
      hold(component('md-link', { href: safeUrl(url), external: !safeUrl(url).startsWith('#'), label: formatEmphasis(global.PMS.displayDates(label)) }))
    );
    // bare URLs
    s = s.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)'"\]]/g, (url) => hold(component('md-link', { href: url, external: true, label: url })));
    // [!info], as used to start a callout
    s = s.replace(/\[!info\]/gi, () => hold(component('md-info')));
    if (status) {
      // The status control also shows the priority, so its token is dropped from the text.
      const name = esc(status.name).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      // A recurring task's is R and its period, as in [#R|5D].
      const pattern = new RegExp('^([*_\\s]*)' + name + '(\\*\\*|__|\\*|_)?(\\s*' + rules.PRIORITY + ')?');
      s = s.replace(pattern, (_, pre, closer) => pre + hold(status.html) + (closer || ''));
    }
    // any other org-style priority [#A], or a recurring [#R|5D] shown as R
    s = s.replace(rules.anyPriority(), (_, p) => hold(component('md-priority', { level: p.toLowerCase(), priority: p })));

    // Code and URLs are already held aside, so they keep their exact characters.
    s = global.PMS.displayDates(s);

    s = formatEmphasis(s);

    // #tags (must start with a letter, preceded by start or whitespace)
    s = s.replace(/(^|\s)#([A-Za-z][\w\-/]*)/g, (_, pre, tag) => pre + hold(component('md-tag', { tag })));

    // restore placeholders (may be nested)
    let prev;
    do {
      prev = s;
      s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[Number(i)]);
    } while (s !== prev);
    return s;
  }

  function formatEmphasis(s) {
    const del = (_, text) => component('md-del', { text });
    const strong = (_, pre, text) => pre + component('md-strong', { text });
    const em = (_, pre, text) => pre + component('md-em', { text });
    return s
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, del)
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, (_, text) => component('md-strong', { text }))
      .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, strong)
      .replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?!\*)/g, em)
      .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, em);
  }

  // Marks a line's HTML with where it came from, on pages that edit or link to lines.
  const marked = (text, no, ctx) => (ctx.marks ? component('md-source', { src: no - ctx.firstLine, at: no, text }) : text);

  // Formats a document line, adding the status control if the scanner found a status there.
  function lineInline(text, no, ctx) {
    const item = ctx.todos.get(no);
    return marked(inline(text, item && item.status && ctx.badge ? { name: item.status, html: ctx.badge(item) } : null), no, ctx);
  }

  // ---------- lists ----------

  function parseList(lines, nos, start, ctx) {
    // Collect the contiguous list block.
    const block = [];
    let i = start;
    while (i < lines.length) {
      const line = lines[i];
      // A comment on a line of its own, such as a milestone's count of tasks in the Task
      // Archive, isn't shown, as in Obsidian.
      if (/^\s*<!--.*-->\s*$/.test(line)) {
        i++;
        continue;
      }

      if (line.trim() === '') {
        // Blank line: continue only if the next non-blank line is still part of the list.
        let j = i + 1;
        while (j < lines.length && lines[j].trim() === '') j++;
        if (j < lines.length && (RE.item.test(lines[j]) || indentOf(lines[j]) > 0)) {
          i = j;
          continue;
        }
        break;
      }
      if (RE.item.test(line) || indentOf(line) > 0 || !isBlockStart(line)) block.push({ line, no: nos[i] });
      else break;
      i++;
    }

    // Build a tree using indentation.
    const root = { indent: -1, list: null, children: [] };
    const stack = []; // { indent, list }
    let lastItem = null;

    for (const { line, no } of block) {
      const m = line.match(RE.item);
      if (!m) {
        if (lastItem) lastItem.cont.push({ text: line.trim(), no });
        continue;
      }
      const indent = indentOf(m[1]);
      const ordered = /\d/.test(m[2]);
      let text = m[3];
      let task = null;
      const t = text.match(RE.task);
      if (t) {
        task = t[1].toLowerCase() === 'x';
        text = t[2];
      }
      const item = { text, no, task, cancelled: task !== null && isCancelled(text), cont: [], children: [] };

      while (stack.length && stack[stack.length - 1].indent > indent) stack.pop();
      let top = stack[stack.length - 1];
      if (!top || top.indent < indent) {
        const list = { ordered, items: [] };
        const parentItem = top ? top.list.items[top.list.items.length - 1] : null;
        (parentItem ? parentItem.children : root.children).push(list);
        stack.push({ indent, list });
        top = stack[stack.length - 1];
      }
      top.list.items.push(item);
      lastItem = item;
    }

    return { html: root.children.map((l) => renderList(l, ctx)).join(''), next: i };
  }

  // True if the scanner found an ARCHIVED type status on this line, and SHOWARCHIVED in
  // _Options/Options.csv isn't on (that comes from the api/tags.js script too).
  const isArchivedRow = (no, ctx) => {
    if (global.PMS_SHOW_ARCHIVED) return false;
    const item = ctx.todos.get(no);
    return Boolean(item) && item.type === 'ARCHIVED';
  };

  // An archived item isn't shown, and takes anything nested under it along, unless SHOWARCHIVED is on.
  function renderItem(it, ctx) {
    if (isArchivedRow(it.no, ctx)) return '';
    const cls = [];
    const scanned = it.task !== null ? ctx.todos.get(it.no) : null;
    if (it.task !== null) cls.push('task', it.task ? 'done' : 'open');
    if (it.cancelled) cls.push('cancelled');
    if (scanned && !scanned.status) cls.push('untagged');
    let body = '';
    if (scanned && ctx.checkbox) body += ctx.checkbox(scanned);
    else if (it.task !== null) body += component('md-check', { label: it.task ? '[done]' : '[open]' });
    if (scanned && ctx.dragRows) body = component('md-row-handle') + body;
    body += component('md-item-text', { attrs: scanned && ctx.editAttrs ? ctx.editAttrs(scanned) : '', text: lineInline(it.text, it.no, ctx) });
    // A task with subtasks shows how many of them are done, as a milestone does.
    const subtasks = it.task !== null ? countSubtasks(it, ctx) : null;
    if (subtasks && subtasks.total) body += component('md-subtask-count', subtasks);
    if (scanned && ctx.rowMenu) body += ctx.rowMenu(scanned);
    for (const c of it.cont) {
      body += RE.meta.test(c.text)
        ? component('md-item-meta', { text: marked(global.PMS.displayDates(esc(c.text)), c.no, ctx) })
        : component('md-item-cont', { text: lineInline(c.text, c.no, ctx) });
    }
    body += it.children.map((l) => renderList(l, ctx)).join('');
    return component('md-item', { classes: cls.join(' '), body });
  }

  // A task's subtasks at every depth, leaving out cancelled ones. Archived ones are hidden
  // but still count as done.
  function countSubtasks(it, ctx) {
    let total = 0;
    let done = 0;
    const walk = (item) =>
      item.children.forEach((list) =>
        list.items.forEach((child) => {
          if (child.task !== null && !child.cancelled) {
            total++;
            if (child.task || isArchivedRow(child.no, ctx)) done++;
          }
          walk(child);
        })
      );
    walk(it);
    return { total, done };
  }

  function renderList(list, ctx) {
    const items = list.items.map((it) => renderItem(it, ctx)).join('');
    if (!items) return '';
    return component('md-list', { tag: list.ordered ? 'ol' : 'ul', tasks: list.items.some((it) => it.task !== null), items });
  }

  // ---------- blocks ----------

  // opts.todos:       Map of source line number -> scanned status item
  // opts.badge:       builds the HTML control for an item's status
  // opts.checkbox:    builds the HTML control for an item's checkbox
  // opts.editAttrs:   builds attributes that make an item's text editable
  // opts.rowMenu:     builds the grey menu at the end of a task's row
  // opts.lineNumbers: source line number of each line in `md`, when md is an excerpt
  // opts.marks:       marks each line with its source line
  // opts.titleLine, opts.titleHtml: replaces the contents of the page title
  // opts.lineHtml:    { line, html } replaces a paragraph line with HTML
  // opts.appendTo:    Map of source line -> HTML to add to the end of that paragraph line
  // opts.insertAfter: Map of source line -> HTML to add as a new line after it
  function render(md, opts) {
    const o = opts || {};
    const lines = normalise(md).split('\n');
    const nos = o.lineNumbers || lines.map((_, i) => i + 1);
    const ctx = {
      marks: o.marks,
      firstLine: nos[0],
      todos: o.todos || new Map(),
      badge: o.badge,
      checkbox: o.checkbox,
      editAttrs: o.editAttrs,
      rowMenu: o.rowMenu,
      dragRows: o.dragRows, // tasks get a handle to drag them within their list
      titleLine: o.titleLine,
      titleHtml: o.titleHtml,
      lineHtml: o.lineHtml || {},
      appendTo: o.appendTo || new Map(),
      insertAfter: o.insertAfter || new Map(),
    };
    return renderLines(lines, nos, ctx);
  }

  function renderLines(lines, nos, ctx) {
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (line.trim() === '') {
        i++;
        continue;
      }

      const fence = line.match(RE.fence);
      if (fence) {
        const marker = fence[1];
        const lang = fence[2].trim();
        const code = [];
        const no = nos[i];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(marker)) code.push(lines[i++]);
        i++; // closing fence
        out.push(component('md-pre', { lang: lang ? esc(lang) : '', code: esc(code.join('\n')), src: no - ctx.firstLine, at: ctx.marks ? no : '' }));
        continue;
      }

      const h = line.match(RE.heading);
      if (h) {
        const level = h[1].length;
        const inner = nos[i] === ctx.titleLine && ctx.titleHtml ? marked(ctx.titleHtml, nos[i], ctx) : lineInline(h[2], nos[i], ctx);
        out.push(component('md-heading', { level, id: slug(h[2]), inner }));
        if (ctx.insertAfter.has(nos[i])) out.push(component('md-paragraph', { inner: ctx.insertAfter.get(nos[i]) }));
        i++;
        continue;
      }

      if (RE.hr.test(line)) {
        out.push(component('md-rule'));
        i++;
        continue;
      }

      if (RE.quote.test(line)) {
        const q = [];
        const qNos = [];
        while (i < lines.length && RE.quote.test(lines[i])) {
          q.push(lines[i].match(RE.quote)[1]);
          qNos.push(nos[i]);
          i++;
        }
        out.push(component('md-quote', { inner: renderLines(q, qNos, ctx) }));
        continue;
      }

      if (RE.item.test(line)) {
        const res = parseList(lines, nos, i, ctx);
        out.push(res.html);
        i = res.next;
        continue;
      }

      // Paragraph: gather until a blank line or another block starts.
      const para = [];
      while (i < lines.length && lines[i].trim() !== '' && !(para.length && isBlockStart(lines[i]))) {
        if (isArchivedRow(nos[i], ctx)) {
          i++;
          while (i < lines.length && RE.meta.test(lines[i].trim())) i++; // its CLOSED line and so on
          continue;
        }
        const content = nos[i] === ctx.lineHtml.line ? marked(ctx.lineHtml.html, nos[i], ctx) : lineInline(lines[i].trim(), nos[i], ctx);
        para.push(content + (ctx.appendTo.get(nos[i]) || ''));
        if (ctx.insertAfter.has(nos[i])) para.push(ctx.insertAfter.get(nos[i]));
        i++;
      }
      if (para.length) out.push(component('md-paragraph', { inner: para.join(component('md-break')) }));
    }

    return out.join('\n');
  }

  function slug(s) {
    return String(s)
      .toLowerCase()
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-');
  }

  // ---------- Octapu System parsers ----------

  // Title (first H1) and **Key**: value fields, with the line numbers they came from.
  function parseMeta(md) {
    const lines = normalise(md).split('\n');
    const meta = { title: null, fields: {}, order: [], lines: [] };
    lines.forEach((line, idx) => {
      if (meta.title === null) {
        const h = line.match(/^#\s+(.*?)\s*$/);
        if (h) {
          meta.title = h[1];
          meta.lines.push(idx);
          return;
        }
      }
      const f = line.trim().match(RE.field) || line.trim().match(RE.namedField);
      if (f) {
        const key = f[1].trim();
        meta.fields[key.toLowerCase()] = f[2].trim();
        meta.order.push(key);
        meta.lines.push(idx);
      }
    });
    return meta;
  }

  // Every ### under "## Milestones" with its checkbox stats (rules.js). Archived rows count as
  // done; their status names come from _Options/Status.csv by way of the api/tags.js script.
  const parseMilestones = (md) => rules.parseMilestones(md, global.PMS_ARCHIVED_STATUSES || []);

  global.PMS = Object.assign(global.PMS || {}, {
    markdown: {
      render,
      inline,
      parseMeta,
      parseMilestones,
      normalise,
      setImageBase: (base) => {
        imageBase = base;
      },
      setNetworkingPage: (page) => {
        currentNetworkingPage = page;
      },
    },
  });
})(window);
