/**
 * Output formatting shared by the CLI, MCP server and HTTP server.
 *
 * Modes:
 *   compact-hybrid (default)  whitespace-collapsed grid + a compact [ref] legend
 *   grid                      the bare grid
 *   semantic | hybrid | json  structured JSON (CLI only; unchanged)
 */

const { formatLegend } = require('./legend');

const DEFAULT_OUTPUT_MODE = 'compact-hybrid';
const OUTPUT_MODES = ['compact-hybrid', 'grid', 'semantic', 'hybrid', 'json'];
const LEGEND_HEADER = '--- refs ---';

/**
 * @param {string} value
 * @returns {string|null} canonical mode, or null if unknown
 */
function normalizeOutputMode(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'compact') return 'compact-hybrid';
  return OUTPUT_MODES.includes(v) ? v : null;
}

/** grid + legend as one text block. */
function formatCompactHybrid(result) {
  const legend = formatLegend(result.legend);
  return legend ? `${result.view}\n\n${LEGEND_HEADER}\n${legend}` : result.view;
}

/**
 * Text for one snapshot.
 *
 * @param {object} result  AgentBrowser snapshot result
 * @param {{mode?:string, diff?:boolean}} [options]
 *        diff: the caller asked for diff mode (result.diff was computed)
 */
function formatSnapshotText(result, options = {}) {
  const mode = normalizeOutputMode(options.mode) || DEFAULT_OUTPUT_MODE;

  if (options.diff && result.diff) {
    if (result.diff.mode === 'diff') return result.diff.text;
    if (result.diff.reason && result.diff.reason !== 'no-previous-snapshot') {
      const note = `[full snapshot: ${result.diff.reason}]`;
      return `${note}\n${mode === 'grid' ? result.view : formatCompactHybrid(result)}`;
    }
  }
  return mode === 'grid' ? result.view : formatCompactHybrid(result);
}

/**
 * JSON body for the HTTP API. Always additive to the legacy
 * {view, elements, meta} shape: `legend` (text) is added, and with diff mode
 * a small diff replaces the full view/elements when it is cheaper.
 *
 * @param {object} result
 * @param {{diff?:boolean}} [options]
 */
function buildSnapshotPayload(result, options = {}) {
  const legend = formatLegend(result.legend);
  const diff = options.diff ? result.diff : null;

  if (diff && diff.mode === 'diff') {
    const wanted = new Set([...diff.addedRefs, ...diff.changedRefs].map(String));
    const elements = {};
    for (const [ref, el] of Object.entries(result.elements || {})) {
      if (wanted.has(ref)) elements[ref] = el;
    }
    return {
      diff: {
        mode: 'diff',
        text: diff.text,
        addedRefs: diff.addedRefs,
        removedRefs: diff.removedRefs,
        changedRefs: diff.changedRefs,
        stats: diff.stats,
      },
      elements,
      meta: result.meta,
    };
  }

  const payload = {
    view: result.view,
    elements: result.elements,
    legend,
    meta: result.meta,
  };
  if (diff) payload.diff = { mode: 'full', reason: diff.reason };
  return payload;
}

module.exports = {
  DEFAULT_OUTPUT_MODE,
  OUTPUT_MODES,
  LEGEND_HEADER,
  normalizeOutputMode,
  formatCompactHybrid,
  formatSnapshotText,
  buildSnapshotPayload,
};
