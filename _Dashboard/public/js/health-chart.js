// What the Financial Overview's charts share: the Overview's health over time by month, and
// the Report tab's month by day. Sizes, colours, the axis, bars and the trend line.
(function () {
  'use strict';
  const { formatMoney } = window.PMS.rules;

  const H = 240;
  const PAD = { top: 12, right: 16, bottom: 28, left: 72 };
  // A tentacle keeps its colour by its place in Tentacles.csv, so adding lines never repaints the others.
  const COLOURS = ['--accent', '--tentacle', '--project', '--caution', '--pending', '--text-soft'];
  const TREND_COLOUR = 'var(--caution)'; // priority B's colour
  const r1 = (n) => Math.round(n * 10) / 10;
  // A YYYY-MM-DD date as a day number, so dates can be placed along an axis.
  const dayOf = (date) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86400000;
  const tickMoney = (n) => formatMoney(n).replace(/\.00$/, '');

  // A bar from `base` to `end` (above or below it), rounded only at the end away from £0.
  function barPath(left, width, base, end) {
    const right = r1(left + width);
    const r = Math.min(3, width / 2, Math.abs(base - end));
    const s = end < base ? 1 : -1; // which way the corners curve back towards the base
    return `M${left} ${base} L${left} ${r1(end + s * r)} Q${left} ${end} ${r1(left + r)} ${end} L${r1(right - r)} ${end} Q${right} ${end} ${right} ${r1(end + s * r)} L${right} ${base} Z`;
  }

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

  // The straight line that fits a set of { day, value } points best (least squares), or null
  // for fewer than two days.
  function trendOf(points) {
    const n = points.length;
    const meanX = points.reduce((a, p) => a + p.day, 0) / n;
    const meanY = points.reduce((a, p) => a + p.value, 0) / n;
    const spread = points.reduce((a, p) => a + (p.day - meanX) ** 2, 0);
    if (n < 2 || !spread) return null;
    const slope = points.reduce((a, p) => a + (p.day - meanX) * (p.value - meanY), 0) / spread;
    return (day) => meanY + slope * (day - meanX);
  }

  // A tentacle line's colour, by its place in the list of tentacles.
  const colourOf = (tentacles, id) => 'var(' + COLOURS[Math.max(0, tentacles.findIndex((t) => t.id === id)) % COLOURS.length] + ')';

  window.PMS.healthChart = { H, PAD, COLOURS, TREND_COLOUR, r1, dayOf, tickMoney, barPath, niceScale, trendOf, colourOf };
})();
