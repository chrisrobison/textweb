/**
 * Diff-based incremental snapshots (pure functions — no browser required).
 *
 * Multi-step flows (form filling, pagination, SPA updates) re-send the whole
 * grid every turn. When only a small part of the page changed we send a
 * contextual line diff plus added/removed/changed [ref] entries instead, and
 * fall back to a full snapshot whenever a diff would not be cheaper or would
 * not be meaningful.
 *
 * Stable refs: refs are normally numbered in reading order, so inserting one
 * element would renumber everything after it and make "added/removed refs"
 * meaningless. `createRefAllocator` keeps an element's ref across snapshots
 * of the same page (matched by selector + semantic [+ text for static
 * elements]) and gives new elements fresh numbers above the previous maximum.
 */

const { formatLegendEntry } = require('./legend');

const DEFAULTS = Object.freeze({
  contextLines: 2,
  maxChangedRatio: 0.4,
  maxLcsCells: 4_000_000,
});

// Inputs change their visible text as the user types, so their identity must
// not include it.
const VALUE_BEARING = new Set(['input', 'textarea', 'select', 'checkbox', 'radio', 'file']);

/** Identity of an element across snapshots. Works on raw elements and on ref-map entries. */
function refKey(el) {
  const text = VALUE_BEARING.has(el.semantic) ? '' : String(el.text || '');
  return `${el.semantic || el.tag || ''}|${el.selector || ''}|${text}`;
}

/**
 * @param {object|null} prevElements previous ref map ({ref: entry}) or null
 * @returns {{assign:(key:string)=>number, count:()=>number}}
 */
function createRefAllocator(prevElements) {
  const keyToRef = new Map();
  let nextRef = 0;

  if (prevElements) {
    const seen = new Map();
    for (const [ref, entry] of Object.entries(prevElements)) {
      const base = refKey(entry);
      const n = seen.get(base) || 0;
      seen.set(base, n + 1);
      keyToRef.set(`${base}#${n}`, Number(ref));
      nextRef = Math.max(nextRef, Number(ref) + 1);
    }
  }

  const seenNow = new Map();
  const used = new Set();
  let assigned = 0;

  return {
    assign(key) {
      const n = seenNow.get(key) || 0;
      seenNow.set(key, n + 1);
      const full = `${key}#${n}`;
      let ref = keyToRef.get(full);
      if (ref === undefined || used.has(ref)) ref = nextRef++;
      used.add(ref);
      assigned += 1;
      return ref;
    },
    count: () => assigned,
  };
}

/**
 * Edit script between two line arrays. Returns null when the problem is too
 * large to diff cheaply (caller falls back to a full snapshot).
 *
 * @returns {Array<{type:'='|'-'|'+', prev?:number, curr?:number}>|null}
 */
function diffLines(prev, curr, maxCells = DEFAULTS.maxLcsCells) {
  let start = 0;
  const minLen = Math.min(prev.length, curr.length);
  while (start < minLen && prev[start] === curr[start]) start++;

  let endPrev = prev.length - 1;
  let endCurr = curr.length - 1;
  while (endPrev >= start && endCurr >= start && prev[endPrev] === curr[endCurr]) {
    endPrev--;
    endCurr--;
  }

  const n = endPrev - start + 1;
  const m = endCurr - start + 1;
  if (n > 0 && m > 0 && n * m > maxCells) return null;

  const ops = [];
  for (let i = 0; i < start; i++) ops.push({ type: '=', prev: i, curr: i });

  if (n > 0 && m > 0) {
    // LCS length table over the differing middle section.
    const w = m + 1;
    const table = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * w + j] = prev[start + i] === curr[start + j]
          ? table[(i + 1) * w + j + 1] + 1
          : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (prev[start + i] === curr[start + j]) {
        ops.push({ type: '=', prev: start + i, curr: start + j });
        i++; j++;
      } else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) {
        ops.push({ type: '-', prev: start + i });
        i++;
      } else {
        ops.push({ type: '+', curr: start + j });
        j++;
      }
    }
    while (i < n) ops.push({ type: '-', prev: start + i++ });
    while (j < m) ops.push({ type: '+', curr: start + j++ });
  } else {
    for (let i = 0; i < n; i++) ops.push({ type: '-', prev: start + i });
    for (let j = 0; j < m; j++) ops.push({ type: '+', curr: start + j });
  }

  for (let k = 1; endPrev + k < prev.length; k++) {
    ops.push({ type: '=', prev: endPrev + k, curr: endCurr + k });
  }
  return ops;
}

/**
 * Group an edit script into unified-diff hunks with `context` lines around
 * each change. Nearby changes share a hunk.
 */
function buildHunks(ops, prev, curr, context = DEFAULTS.contextLines) {
  const changeIdx = [];
  ops.forEach((op, idx) => { if (op.type !== '=') changeIdx.push(idx); });
  if (!changeIdx.length) return [];

  const ranges = [];
  let from = Math.max(0, changeIdx[0] - context);
  let to = Math.min(ops.length - 1, changeIdx[0] + context);
  for (let k = 1; k < changeIdx.length; k++) {
    const lo = Math.max(0, changeIdx[k] - context);
    const hi = Math.min(ops.length - 1, changeIdx[k] + context);
    if (lo <= to + 1) {
      to = Math.max(to, hi);
    } else {
      ranges.push([from, to]);
      from = lo;
      to = hi;
    }
  }
  ranges.push([from, to]);

  return ranges.map(([lo, hi]) => {
    const slice = ops.slice(lo, hi + 1);
    const prevCount = slice.filter((o) => o.type !== '+').length;
    const currCount = slice.filter((o) => o.type !== '-').length;
    const firstPrev = slice.find((o) => o.prev !== undefined);
    const firstCurr = slice.find((o) => o.curr !== undefined);
    // Unified-diff convention: a zero-length side reports the line *before*.
    const prevStart = firstPrev ? firstPrev.prev + 1 : 0;
    const currStart = firstCurr ? firstCurr.curr + 1 : 0;
    const lines = slice.map((o) => {
      if (o.type === '=') return ` ${curr[o.curr]}`;
      if (o.type === '-') return `-${prev[o.prev]}`;
      return `+${curr[o.curr]}`;
    });
    return {
      header: `@@ -${prevStart},${prevCount} +${currStart},${currCount} @@`,
      lines,
    };
  });
}

function originAndPath(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return String(url || '');
  }
}

/** Same origin + pathname (query string and hash are ignored — SPAs mutate them). */
function samePage(a, b) {
  return !!a && !!b && originAndPath(a) === originAndPath(b);
}

/**
 * Compare two snapshots.
 *
 * @param {object|null} prev {url, view, elements, legend, layoutKey}
 * @param {object} curr      same shape
 * @param {{contextLines?:number, maxChangedRatio?:number, fullLength?:number}} [options]
 *        fullLength = size (chars) of the full output the diff would replace
 * @returns {object} {mode:'full', reason} | {mode:'diff', ...}
 */
function computeDiff(prev, curr, options = {}) {
  const contextLines = options.contextLines ?? DEFAULTS.contextLines;
  const maxChangedRatio = options.maxChangedRatio ?? DEFAULTS.maxChangedRatio;

  if (!prev) return { mode: 'full', reason: 'no-previous-snapshot' };
  if (!samePage(prev.url, curr.url)) return { mode: 'full', reason: 'url-changed' };
  if (prev.layoutKey !== curr.layoutKey) return { mode: 'full', reason: 'layout-options-changed' };

  const prevLines = String(prev.view).split('\n');
  const currLines = String(curr.view).split('\n');
  const ops = diffLines(prevLines, currLines);
  if (!ops) return { mode: 'full', reason: 'too-large-to-diff' };

  const removed = ops.filter((o) => o.type === '-').length;
  const added = ops.filter((o) => o.type === '+').length;
  const changedRows = Math.max(added, removed); // a replaced line counts once
  const totalRows = Math.max(prevLines.length, currLines.length, 1);
  const ratio = changedRows / totalRows;
  if (ratio >= maxChangedRatio) {
    return { mode: 'full', reason: 'too-many-changes', changedRows, totalRows, ratio };
  }

  const hunks = buildHunks(ops, prevLines, currLines, contextLines);

  // Ref bookkeeping (valid because refs are stable within a page).
  const prevRefs = new Set(Object.keys(prev.elements || {}).map(Number));
  const currRefs = new Set(Object.keys(curr.elements || {}).map(Number));
  const prevLegend = new Map((prev.legend || []).map((e) => [e.ref, formatLegendEntry(e)]));
  const currLegend = new Map((curr.legend || []).map((e) => [e.ref, e]));

  const removedRefs = [...prevRefs].filter((r) => !currRefs.has(r)).sort((a, b) => a - b);
  const addedRefs = [...currRefs].filter((r) => !prevRefs.has(r)).sort((a, b) => a - b);
  const changedRefs = [...currRefs]
    .filter((r) => prevRefs.has(r) && currLegend.has(r) && prevLegend.get(r) !== formatLegendEntry(currLegend.get(r)))
    .sort((a, b) => a - b);

  const refLine = (r) => (currLegend.has(r) ? formatLegendEntry(currLegend.get(r)) : `[${r}]`);
  const out = [];
  out.push(`=== DIFF vs previous snapshot: ${changedRows}/${totalRows} rows changed ===`);
  if (!hunks.length) out.push('(no grid changes)');
  for (const h of hunks) {
    out.push(h.header);
    out.push(...h.lines);
  }
  for (const r of addedRefs) out.push(`+ref ${refLine(r)}`);
  if (removedRefs.length) out.push(`-ref ${removedRefs.join(' ')}`);
  for (const r of changedRefs) out.push(`~ref ${refLine(r)}`);
  const text = out.join('\n');

  if (typeof options.fullLength === 'number' && text.length >= options.fullLength) {
    return { mode: 'full', reason: 'diff-larger-than-full', changedRows, totalRows, ratio };
  }

  return {
    mode: 'diff',
    text,
    hunks,
    addedRefs,
    removedRefs,
    changedRefs,
    stats: { changedRows, totalRows, ratio: Number(ratio.toFixed(3)), diffChars: text.length },
  };
}

module.exports = {
  computeDiff,
  diffLines,
  buildHunks,
  createRefAllocator,
  refKey,
  samePage,
  DEFAULTS,
};
