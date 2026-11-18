/**
 * Reference legend for the compact-hybrid output mode (pure functions).
 *
 * The 2D grid shows *where* things are; the legend appends the target
 * metadata the grid cannot carry (href, aria-label, placeholder, value, role,
 * state) so an agent never needs a second semantic query.
 *
 * One line per interactive [ref]:
 *   [12] button
 *   [13] link "Pricing" href="/pricing"
 *   [14] input[email] label="Work email" placeholder="you@example.com" required
 *
 * Redundancy rules:
 *  - The element's text is omitted when it is already 100% visible verbatim in
 *    its grid cell — UNLESS the element carries an href, value, checked or
 *    disabled state (then it is repeated so the entry stands alone).
 *  - A form label is omitted when the same text is visible somewhere in the grid.
 *  - aria-label / role are only shown when they add information.
 */

const MAX_STRING = 80;
const MAX_HREF = 120;

const CONTROL_SEMANTICS = new Set(['input', 'textarea', 'select', 'checkbox', 'radio', 'file']);

function clip(value, max = MAX_STRING) {
  const s = String(value).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function quote(value, max) {
  return JSON.stringify(clip(value, max));
}

/**
 * Make an href as short as possible relative to the page it was found on.
 */
function relativizeHref(href, pageUrl) {
  if (!href) return null;
  if (/^javascript:/i.test(href)) return null;
  try {
    const target = new URL(href);
    if (pageUrl) {
      const base = new URL(pageUrl);
      // An anchor within the current document is just its fragment — this holds
      // for file: pages too (their origin is opaque, so origin can't be compared).
      const sameDocument = target.protocol === base.protocol && target.host === base.host
        && target.pathname === base.pathname && target.search === base.search;
      if (sameDocument && target.hash) return target.hash;
      // Other same-origin links shrink to a path. file:, data: etc. have an
      // opaque origin ("null"); those stay absolute.
      if (target.origin !== 'null' && target.origin === base.origin) {
        return target.pathname + target.search + target.hash;
      }
    }
    return href;
  } catch {
    return href;
  }
}

function kindOf(el) {
  switch (el.semantic) {
    case 'link':
    case 'button':
    case 'input':
    case 'textarea':
    case 'checkbox':
    case 'radio':
    case 'select':
    case 'file':
      return el.semantic;
    default:
      return el.role || el.tag || 'element';
  }
}

function isVerbatimVisible(text, cell) {
  const t = String(text || '').trim();
  if (!t) return true; // nothing to show
  return String(cell || '').includes(t);
}

/**
 * Build one structured legend entry. Returns only the fields that carry
 * information; `formatLegendEntry` turns it into a line.
 *
 * @param {{ref:number|string, el:object, cell:string}} source
 * @param {{pageUrl?:string, viewText?:string}} [ctx]
 */
function buildLegendEntry(source, ctx = {}) {
  const { ref, el, cell } = source;
  const kind = kindOf(el);
  const entry = { ref: Number(ref), kind };

  if (el.semantic === 'input' && el.inputType && el.inputType !== 'text') {
    entry.inputType = el.inputType;
  }

  const href = el.semantic === 'link' ? relativizeHref(el.href, ctx.pageUrl) : null;
  if (href) entry.href = clip(href, MAX_HREF);

  const isControl = CONTROL_SEMANTICS.has(el.semantic);
  const hasValue = isControl && el.value != null && String(el.value) !== '';
  const flagChecked = (el.semantic === 'checkbox' || el.semantic === 'radio') && !!el.checked;
  const flagDisabled = !!el.disabled;

  // Text: repeat it only when not verbatim in the cell, or when the entry
  // carries href/value/checked/disabled and would otherwise be unanchored.
  const text = isControl ? '' : String(el.text || '').trim();
  const stateful = !!href || hasValue || flagChecked || flagDisabled;
  if (text && (stateful || !isVerbatimVisible(text, cell))) {
    entry.text = clip(text);
  }

  // Accessible name from aria-label, when it says something the text doesn't.
  const aria = String(el.ariaLabel || '').trim();
  if (aria && aria !== text) entry.ariaLabel = clip(aria);

  // Form-control label, unless it is already visible in the grid.
  if (isControl) {
    const label = String(el.label || '').trim();
    const labelVisible = label && ctx.viewText && ctx.viewText.toLowerCase().includes(label.toLowerCase());
    if (label && !labelVisible && label !== aria) entry.label = clip(label);
  }

  if (isControl && el.placeholder) entry.placeholder = clip(el.placeholder);
  if (hasValue && el.semantic !== 'checkbox' && el.semantic !== 'radio') entry.value = clip(el.value);

  if (el.role && el.role !== kind && el.role !== el.semantic) entry.role = el.role;

  if (flagChecked) entry.checked = true;
  if (flagDisabled) entry.disabled = true;
  if (el.required) entry.required = true;

  return entry;
}

function formatLegendEntry(entry) {
  const kind = entry.inputType ? `${entry.kind}[${entry.inputType}]` : entry.kind;
  const parts = [`[${entry.ref}] ${kind}`];
  if (entry.text !== undefined) parts.push(quote(entry.text));
  if (entry.href !== undefined) parts.push(`href=${quote(entry.href, MAX_HREF)}`);
  if (entry.ariaLabel !== undefined) parts.push(`aria-label=${quote(entry.ariaLabel)}`);
  if (entry.label !== undefined) parts.push(`label=${quote(entry.label)}`);
  if (entry.placeholder !== undefined) parts.push(`placeholder=${quote(entry.placeholder)}`);
  if (entry.value !== undefined) parts.push(`value=${quote(entry.value)}`);
  if (entry.role !== undefined) parts.push(`role=${entry.role}`);
  if (entry.checked) parts.push('checked');
  if (entry.disabled) parts.push('disabled');
  if (entry.required) parts.push('required');
  return parts.join(' ');
}

/**
 * @param {Array<{ref:number|string, el:object, cell:string}>} sources
 * @param {{pageUrl?:string, viewText?:string}} [ctx]
 * @returns {Array<object>} structured entries, in ref order
 */
function buildLegend(sources, ctx = {}) {
  return sources
    .map((s) => buildLegendEntry(s, ctx))
    .sort((a, b) => a.ref - b.ref);
}

/**
 * @param {Array<object>} entries
 * @returns {string} one line per entry ('' when there are none)
 */
function formatLegend(entries) {
  return (entries || []).map(formatLegendEntry).join('\n');
}

module.exports = {
  buildLegend,
  buildLegendEntry,
  formatLegend,
  formatLegendEntry,
  relativizeHref,
  isVerbatimVisible,
};
