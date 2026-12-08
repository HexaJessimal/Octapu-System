// The box that edits markdown in place. It shows the text as written, but each line keeps the
// size and weight it has on the page, so nothing jumps when editing starts. A textarea can't do
// that, so this is an editable element whose text is kept here: every change is made to
// `text`, and the lines that changed are drawn again.
(function (global) {
  'use strict';
  const { component, element, escapeHtml } = global.PMS;

  // ---------- drawing a line ----------

  // Parts of a line shown as they are on the page, with the marks around them kept but faded.
  const MARKED = [
    ['code', /(`+)(?!`)(.+?)\1(?!`)/],
    ['strong', /(\*\*|__)(?=\S)(.+?)\1/],
    ['del', /(~~)(?=\S)(.+?)\1/],
    ['em', /(?<![\w*])([*_])(?=[^\s*_])([^*_]+)\1(?!\w)/],
  ];
  const WHOLE = [
    ['link', /\[\[[^[\]]+\]\]|\[[^\]]+\]\([^()\s]+\)|\bhttps?:\/\/[^\s<]+/],
    ['tag', /(?<!\S)#[A-Za-z][\w\-/]*/],
  ];
  const PARTS = MARKED.map(([kind, pattern]) => ({ kind, pattern, marked: true })).concat(WHOLE.map(([kind, pattern]) => ({ kind, pattern })));

  const span = (kind, text) => component('source-span', { kind, text });

  function drawInline(text) {
    let html = '';
    let rest = text;
    while (rest) {
      let first = null;
      PARTS.forEach((part) => {
        const m = part.pattern.exec(rest);
        if (m && (!first || m.index < first.m.index)) first = { part, m };
      });
      if (!first) break;
      const { part, m } = first;
      html += escapeHtml(rest.slice(0, m.index)) + (part.marked ? component('source-marked', { kind: part.kind, mark: m[1], text: m[2] }) : span(part.kind, m[0]));
      rest = rest.slice(m.index + m[0].length);
    }
    return html + escapeHtml(rest);
  }

  // What kind of line it is, the marks it opens with, and the rest.
  function readLine(line, inCode) {
    if (inCode) return { kind: 'pre', lead: '', rest: line };
    if (!line.trim()) return { kind: 'blank', lead: '', rest: line };
    const heading = /^(#{1,6})\s+/.exec(line);
    if (heading) return { kind: 'h' + heading[1].length, lead: heading[0], rest: line.slice(heading[0].length) };
    const quote = /^\s{0,3}>\s?/.exec(line);
    if (quote) return { kind: 'quote', lead: quote[0], rest: line.slice(quote[0].length) };
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX/-]\]\s*)?/.exec(line);
    if (item) return { kind: 'item', lead: item[0], rest: line.slice(item[0].length) };
    return { kind: 'text', lead: '', rest: line };
  }

  function drawLines(text) {
    let fence = null; // the marker that opened the code block, while inside one
    return text.split('\n').map((line) => {
      const mark = /^\s*(```|~~~)/.exec(line);
      const inCode = Boolean(fence || mark);
      if (fence) fence = line.trim().startsWith(fence) ? null : fence;
      else if (mark) fence = mark[1];
      const { kind, lead, rest } = readLine(line, inCode);
      const body = kind === 'pre' ? escapeHtml(rest) : drawInline(rest);
      return component('source-line', { kind, hang: kind === 'item' ? lead.length : 0, body: (lead ? span('mark', lead) : '') + body });
    });
  }

  // ---------- the editor ----------

  const UNDO_PAUSE = 1000; // typing without a pause this long is undone together
  const UNDO_STEPS = 500;
  const segmenter = global.Intl && Intl.Segmenter ? new Intl.Segmenter() : null;
  const plain = (text) => String(text).replace(/\r\n?/g, '\n');

  // Makes `field` an editor with a textarea's `value`, plus setCaret(offset), caretOffset()
  // and caretTop() (where the cursor is in the window).
  function textEditor(field) {
    let text = '';
    let drawn = []; // each line's HTML, as it is on the page
    let done = [];
    let undone = [];
    let lastEdit = { kind: '', time: 0 };
    let composing = null; // how things were when an accent or IME began to be typed

    function draw() {
      const lines = drawLines(text);
      while (field.childNodes.length > lines.length) field.lastChild.remove();
      lines.forEach((html, i) => {
        const old = field.childNodes[i];
        if (old && drawn[i] === html) return;
        const line = element('source-holder', { line: html }).firstElementChild;
        if (old) old.replaceWith(line);
        else field.appendChild(line);
      });
      drawn = lines;
    }

    // ----- between a place in the text and a place on the page -----

    function offsetAt(node, offset) {
      const lines = Array.from(field.childNodes);
      const index = node === field ? offset : lines.findIndex((line) => line.contains(node));
      if (index === -1 || index >= lines.length) return text.length;
      const start = lines.slice(0, index).reduce((sum, line) => sum + line.textContent.length + 1, 0);
      if (node === field) return start;
      const range = document.createRange();
      range.setStart(lines[index], 0);
      range.setEnd(node, offset);
      return start + range.toString().length;
    }

    function selected() {
      const s = window.getSelection();
      if (!s.rangeCount || !field.contains(s.anchorNode) || !field.contains(s.focusNode)) return { start: text.length, end: text.length };
      const ends = [offsetAt(s.anchorNode, s.anchorOffset), offsetAt(s.focusNode, s.focusOffset)];
      return { start: Math.min(...ends), end: Math.max(...ends) };
    }

    function setCaret(offset) {
      const before = text.slice(0, offset).split('\n');
      const line = field.childNodes[before.length - 1];
      let left = before[before.length - 1].length;
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && left > node.length) {
        left -= node.length;
        node = walker.nextNode();
      }
      window.getSelection().collapse(node || line, node ? left : 0);
    }

    function caretBox() {
      const s = window.getSelection();
      if (!s.rangeCount || !field.contains(s.focusNode)) return field.getBoundingClientRect();
      const range = document.createRange();
      range.setStart(s.focusNode, s.focusOffset);
      const box = range.getClientRects()[0];
      if (box) return box;
      // A blank line has no text to measure.
      const line = Array.from(field.childNodes).find((l) => l.contains(s.focusNode)) || field;
      return line.getBoundingClientRect();
    }

    // Typing keeps the cursor in sight, clear of the bars at the top and bottom.
    function reveal() {
      const box = caretBox();
      const top = 90;
      const bottom = window.innerHeight - 90;
      if (box.top < top) window.scrollBy(0, box.top - top);
      else if (box.bottom > bottom) window.scrollBy(0, box.bottom - bottom);
    }

    // ----- changing the text -----

    const now = () => ({ text, caret: selected().end });
    function remember(state, kind) {
      const time = Date.now();
      if (kind !== lastEdit.kind || kind === 'other' || time - lastEdit.time > UNDO_PAUSE) done.push(state);
      if (done.length > UNDO_STEPS) done.shift();
      lastEdit = { kind, time };
      undone = [];
    }

    function replace(start, end, added, kind = 'other') {
      const to = plain(added);
      if (start === end && !to) return;
      remember(now(), kind);
      text = text.slice(0, start) + to + text.slice(end);
      draw();
      setCaret(start + to.length);
      reveal();
    }

    function replaceSelected(added, kind) {
      const { start, end } = selected();
      replace(start, end, added, start === end ? kind : 'other');
    }

    function step(from, to) {
      const state = from.pop();
      if (!state) return;
      to.push(now());
      text = state.text;
      lastEdit = { kind: '', time: 0 };
      draw();
      setCaret(Math.min(state.caret, text.length));
      reveal();
    }

    // How much each kind of delete takes when nothing is selected. A letter can be several
    // characters long, such as an emoji.
    const letters = (t) => (segmenter ? Array.from(segmenter.segment(t), (s) => s.segment) : Array.from(t));
    const WORD_BEFORE = /(?:\n|(?:[\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]+)?[^\S\n]*)$/u;
    const WORD_AFTER = /^(?:\n|[^\S\n]*(?:[\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]+)?)/u;
    function deleteText(type) {
      const { start, end } = selected();
      if (start !== end) return replace(start, end, '');
      const before = text.slice(0, start);
      const after = text.slice(start);
      const forward = /Forward$/.test(type);
      let length;
      if (/Word/.test(type)) length = (forward ? WORD_AFTER.exec(after) : WORD_BEFORE.exec(before.slice(-200)))[0].length;
      else if (/Line/.test(type)) length = forward ? (after + '\n').indexOf('\n') : before.length - before.lastIndexOf('\n') - 1;
      // One letter, or the line break when there's nothing left of the line.
      if (!length) length = ((forward ? letters(after.slice(0, 40))[0] : letters(before.slice(-40)).pop()) || '').length;
      const kind = /Content/.test(type) ? 'delete' : 'other';
      if (forward) replace(start, start + length, '', kind);
      else replace(start - length, start, '', kind);
    }

    field.addEventListener('beforeinput', (e) => {
      const type = e.inputType;
      // Accents and IMEs have to change the page themselves. It's read back when they finish.
      if (composing || e.isComposing || /Composition/.test(type)) return;
      e.preventDefault();
      if (type === 'historyUndo') step(done, undone);
      else if (type === 'historyRedo') step(undone, done);
      else if (type === 'insertParagraph' || type === 'insertLineBreak') replaceSelected('\n');
      else if (type === 'insertReplacementText') {
        // A spelling correction, which names the word it replaces.
        const range = e.getTargetRanges()[0];
        const added = e.dataTransfer ? e.dataTransfer.getData('text/plain') : e.data;
        if (range && added) replace(offsetAt(range.startContainer, range.startOffset), offsetAt(range.endContainer, range.endOffset), added);
      } else if (type.startsWith('insert') && e.data) replaceSelected(e.data, 'type');
      else if (type.startsWith('delete')) deleteText(type);
    });

    field.addEventListener('compositionstart', () => {
      composing = now();
    });
    field.addEventListener('compositionend', () => {
      if (!composing) return;
      const { start } = selected();
      const typed = Array.from(field.childNodes, (line) => line.textContent).join('\n');
      if (typed !== composing.text) remember(composing, 'other');
      composing = null;
      text = typed;
      field.textContent = '';
      drawn = [];
      draw();
      setCaret(Math.min(start, text.length));
    });

    field.addEventListener('keydown', (e) => {
      const key = e.key.toLowerCase();
      if (!(e.ctrlKey || e.metaKey) || e.altKey || (key !== 'z' && key !== 'y')) return;
      e.preventDefault();
      if (key === 'y' || e.shiftKey) step(undone, done);
      else step(done, undone);
    });

    // Copies the text as written, rather than the page's own idea of its lines.
    function copy(e) {
      const { start, end } = selected();
      e.preventDefault();
      if (start !== end) e.clipboardData.setData('text/plain', text.slice(start, end));
      return { start, end };
    }
    field.addEventListener('copy', copy);
    field.addEventListener('cut', (e) => {
      const { start, end } = copy(e);
      replace(start, end, '');
    });
    field.addEventListener('paste', (e) => {
      e.preventDefault();
      replaceSelected(e.clipboardData.getData('text/plain'));
    });
    // Text can be dropped in from elsewhere, at the cursor, but not dragged about inside.
    field.addEventListener('dragstart', (e) => e.preventDefault());
    field.addEventListener('drop', (e) => {
      e.preventDefault();
      replaceSelected(e.dataTransfer.getData('text/plain'));
    });

    Object.defineProperty(field, 'value', {
      get: () => text,
      set: (value) => {
        text = plain(value);
        draw();
      },
    });
    Object.assign(field, { setCaret, caretOffset: () => selected().start, caretTop: () => caretBox().top });
  }

  // ---------- where a click on the page is in the text ----------

  // The place in `source` that matches place `at` in `shown`, which is the same text without
  // its markdown, and perhaps with its dates written another way.
  function sourceColumn(source, shown, at) {
    if (at >= shown.length) return source.length;
    const find = (r, s) => source.indexOf(shown.slice(r, r + 4), s);
    if (at === 0) return Math.max(0, find(0, 0));
    let s = 0;
    for (let r = 0; r < at; r++) {
      if (source[s] !== shown[r]) {
        const found = find(r, s);
        if (found === -1) continue;
        s = found;
      }
      s++;
    }
    return s;
  }

  // The text someone sees in `el`, without its buttons, and how far into it a place on the page is.
  function shownText(el, node, offset) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let text = '';
    let at = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement.closest('button, .status-control, .sr-only, .visually-hidden')) continue;
      if (n === node) at = text.length + offset;
      text += n.data;
    }
    return { text, at };
  }

  // The text node and offset under a point in the window.
  function pointOnPage(x, y) {
    if (document.caretPositionFromPoint) {
      const spot = document.caretPositionFromPoint(x, y);
      return spot ? { node: spot.offsetNode, offset: spot.offset } : {};
    }
    const range = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
    return range ? { node: range.startContainer, offset: range.startOffset } : {};
  }

  // Where in `source` the point (x, y) of `target`, which shows it, is. Lines drawn by
  // markdown.js say which line of the source they are (data-src).
  function sourceOffset(target, source, x, y) {
    const { node, offset } = pointOnPage(x, y);
    const text = plain(source);
    const marks = Array.from(target.querySelectorAll('[data-src]'));
    if (!marks.length) {
      const shown = shownText(target, node, offset);
      return shown.at === null ? text.length : sourceColumn(text, shown.text, shown.at);
    }
    // Between lines, or beside them, it's the nearest one.
    const distance = (el) => {
      const box = el.getBoundingClientRect();
      return Math.max(box.top - y, y - box.bottom, 0);
    };
    const mark = marks.find((el) => el.contains(node)) || marks.reduce((best, el) => (distance(el) < distance(best) ? el : best));
    const shown = shownText(mark, node, offset);
    const box = mark.getBoundingClientRect();
    const at = shown.at === null ? (y < box.top || x < box.left ? 0 : shown.text.length) : shown.at;
    const lines = text.split('\n');
    const startOf = (index) => lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
    const index = Math.min(Number(mark.dataset.src), lines.length - 1);
    if (mark.matches('pre')) {
      // A code block is shown as it's written, from the line after its opening marks.
      return Math.min(text.length, startOf(index + 1) + at);
    }
    return startOf(index) + sourceColumn(lines[index], shown.text, at);
  }

  global.PMS.textEditor = { textEditor, sourceOffset };
})(window);
