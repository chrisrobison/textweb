/**
 * Elastic grid layout helpers (pure functions — no browser required).
 *
 * The renderer used to project pixels to characters linearly
 * (col = round(x / charW)). On widescreen viewports that wastes most of every
 * line on empty margins and inter-column gutters. This module builds a
 * *monotone, piecewise-linear* column map instead:
 *
 *   1. Collect the horizontal "ink" interval of every element.
 *   2. Merge intervals; the leftovers between them are gutters.
 *   3. Gutters wider than `minCollapseCols` collapse to `gutterWidth` columns.
 *      The leading margin collapses to 0.
 *
 * Because the map is monotone and applied globally (one map for the whole
 * page), left/center/right relationships and multi-column alignment between
 * different rows are preserved — only the empty space shrinks.
 */

const DEFAULT_GUTTER_WIDTH = 2;
const DEFAULT_MIN_COLLAPSE_COLS = 2;

// A vertical whitespace gap smaller than this many text lines is "normal"
// line spacing and does not earn a blank row in compact mode.
const BLANK_ROW_THRESHOLD_LINES = 0.75;

/**
 * Horizontal extent (in px) that an element actually paints into the grid.
 * Text uses its measured width; boxes whose grid representation is short
 * (inputs, images shown as alt text) use the narrower of box vs. display.
 */
function inkInterval(item, charW) {
  const left = item.x;
  let width = item.w;
  if (typeof item.displayWidth === 'number' && item.semantic !== 'text' && item.semantic !== 'listitem') {
    width = Math.min(width, item.displayWidth * charW);
  }
  if (!(width > 0)) width = charW; // never let an element vanish from occupancy
  return [left, left + width];
}

/**
 * Build a px -> column map that collapses empty horizontal gutters.
 *
 * @param {Array<{x:number,w:number,semantic?:string,displayWidth?:number}>} items
 * @param {number} charW  average character width in px
 * @param {{gutterWidth?:number, minCollapseCols?:number, compact?:boolean}} [options]
 * @returns {{map:(px:number)=>number, widthCols:number, gutters:Array, segments:Array}}
 */
function buildColumnMap(items, charW, options = {}) {
  const gutterWidth = Number.isFinite(options.gutterWidth) ? Math.max(0, options.gutterWidth) : DEFAULT_GUTTER_WIDTH;
  const minCollapseCols = Number.isFinite(options.minCollapseCols) ? options.minCollapseCols : DEFAULT_MIN_COLLAPSE_COLS;
  const compact = options.compact !== false;

  // Strict proportional layout: the legacy linear projection.
  if (!compact || !items.length || !(charW > 0)) {
    const maxRight = items.reduce((m, it) => Math.max(m, it.x + it.w), 0);
    return {
      map: (px) => Math.max(0, px / charW),
      widthCols: maxRight / charW,
      gutters: [],
      segments: [],
    };
  }

  const intervals = items
    .map((it) => inkInterval(it, charW))
    .filter(([l, r]) => Number.isFinite(l) && Number.isFinite(r))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  // Merge: a gap of <= minCollapseCols is ordinary spacing, not a gutter.
  const tolerance = minCollapseCols * charW;
  const segments = [];
  for (const [l, r] of intervals) {
    const last = segments[segments.length - 1];
    if (last && l - last.right <= tolerance) {
      if (r > last.right) last.right = r;
    } else {
      segments.push({ left: l, right: r });
    }
  }

  // Lay segments out in column space.
  let cursor = 0; // column where the current segment starts
  const gutters = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    seg.colStart = cursor;
    seg.cols = (seg.right - seg.left) / charW;
    cursor += seg.cols;
    const next = segments[i + 1];
    if (next) {
      const gapCols = (next.left - seg.right) / charW;
      const collapsed = Math.min(gapCols, gutterWidth);
      seg.gapAfterCols = gapCols;
      seg.gapAfterCollapsed = collapsed;
      gutters.push({ fromPx: seg.right, toPx: next.left, originalCols: gapCols, collapsedCols: collapsed });
      cursor += collapsed;
    }
  }
  const widthCols = cursor;

  function map(px) {
    if (px <= segments[0].left) return Math.max(0, segments[0].colStart + (px - segments[0].left) / charW);
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (px <= seg.right) return seg.colStart + (px - seg.left) / charW;
      const next = segments[i + 1];
      if (next && px < next.left) {
        // Inside a gutter: interpolate across the collapsed width.
        const t = (px - seg.right) / (next.left - seg.right);
        return seg.colStart + seg.cols + t * seg.gapAfterCollapsed;
      }
    }
    const last = segments[segments.length - 1];
    return last.colStart + last.cols + (px - last.right) / charW;
  }

  return { map, widthCols, gutters, segments };
}

/**
 * How many blank grid rows to emit between two visual rows.
 *
 * @param {number} gapPx   whitespace between previous row's bottom and next row's top
 * @param {number} charH   text line height in px
 * @param {boolean} compact
 * @returns {number}
 */
function blankRowsBetween(gapPx, charH, compact = true) {
  if (!(charH > 0) || !(gapPx > 0)) return 0;
  const lines = gapPx / charH;
  if (compact) return lines >= BLANK_ROW_THRESHOLD_LINES ? 1 : 0; // at most 1
  return Math.max(0, Math.round(lines)); // strict: proportional
}

module.exports = {
  buildColumnMap,
  blankRowsBetween,
  inkInterval,
  DEFAULT_GUTTER_WIDTH,
  DEFAULT_MIN_COLLAPSE_COLS,
  BLANK_ROW_THRESHOLD_LINES,
};
