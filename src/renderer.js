/**
 * TextWeb Text Grid Renderer
 * 
 * Converts a rendered web page into a structured text grid with
 * interactive element references. No screenshots, no vision models.
 * 
 * Key design decisions:
 * - Overflow > truncation (never lose information)
 * - Measure actual font metrics from the page
 * - Row-grouping layout (elements grouped by Y position)
 * - Dynamic height (grows to fit all content)
 * - Elastic columns (compactGrid): empty gutters collapse, alignment is kept
 * - Modal isolation: an active dialog is rendered alone; the background loses refs
 */

const { buildColumnMap, blankRowsBetween, DEFAULT_GUTTER_WIDTH } = require('./grid-layout');
const { buildLegend } = require('./legend');
const { refKey } = require('./diff');

// A fixed, high-z container must cover this much of the viewport to count as
// a modal when it carries no dialog semantics of its own.
const MODAL_MIN_VIEWPORT_COVERAGE = 0.4;

/**
 * Measure actual character dimensions from the page's fonts
 */
async function measureCharSize(page) {
  return await page.evaluate(() => {
    // Create a test element using the page's default font
    const el = document.createElement('span');
    const bodyStyle = getComputedStyle(document.body);
    el.style.fontFamily = bodyStyle.fontFamily;
    el.style.fontSize = bodyStyle.fontSize;
    el.style.fontWeight = 'normal';
    el.style.position = 'absolute';
    el.style.visibility = 'hidden';
    el.style.whiteSpace = 'nowrap';
    
    // Use a representative sample of characters for average width
    // (proportional fonts vary per char — average is the best we can do)
    el.textContent = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    document.body.appendChild(el);
    const avgW = el.getBoundingClientRect().width / el.textContent.length;
    const charH = el.getBoundingClientRect().height;
    
    // Also get line height (more accurate for vertical spacing)
    el.textContent = 'X';
    el.style.lineHeight = bodyStyle.lineHeight;
    const lineH = el.getBoundingClientRect().height;
    
    document.body.removeChild(el);
    
    return {
      charW: avgW,
      charH: Math.max(charH, lineH),
      lineH: lineH,
      font: bodyStyle.fontFamily,
      fontSize: bodyStyle.fontSize,
    };
  });
}

/**
 * Extract visible elements plus the active modal overlay (if any).
 *
 * Returns { elements, modal } where `modal` is null or
 * { kind, tag, role, label, coverage, rect } describing the top-most active
 * overlay. Elements carry:
 *   inModal  — lives inside that overlay
 *   occluded — interactive, but another fixed/sticky/top-layer element is
 *              painted over its centre point (a click would hit the overlay)
 */
async function extractPage(page) {
  return await page.evaluate((cfg) => {
    const results = [];
    const interactiveSelector = 'a[href], button, input, select, textarea, [onclick], [role="button"], [role="link"], [tabindex]:not([tabindex="-1"]), summary';
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    function isVisible(el) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      return true;
    }

    function viewportCoverage(rect) {
      const w = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
      const h = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
      return (w * h) / (vw * vh);
    }

    function hasContent(el) {
      return !!el.querySelector(interactiveSelector) || (el.innerText || '').trim().length > 0;
    }

    function maxZ(el) {
      let z = 0;
      for (let c = el; c && c !== document.documentElement; c = c.parentElement) {
        const zi = parseInt(getComputedStyle(c).zIndex, 10);
        if (!isNaN(zi) && zi > z) z = zi;
      }
      return z;
    }

    // ── Active modal detection ────────────────────────────────────────────
    // strong:    <dialog open>, [aria-modal="true"]            (any size)
    // semantic:  [role=dialog|alertdialog], positioned, >=15% of the viewport
    // heuristic: position:fixed, z-index >= 100, >= cfg.minCoverage of the
    //            viewport, with real content (a backdrop alone is ignored)
    function detectModal() {
      const found = [];
      const seen = new Set();
      const consider = (el, kind) => {
        if (seen.has(el) || !isVisible(el)) return;
        seen.add(el);
        found.push({ el, kind, rect: el.getBoundingClientRect() });
      };

      document.querySelectorAll('dialog[open], [aria-modal="true"]').forEach((el) => consider(el, 'strong'));
      document.querySelectorAll('[role="dialog"], [role="alertdialog"]').forEach((el) => {
        if (seen.has(el) || !isVisible(el)) return;
        const pos = getComputedStyle(el).position;
        if ((pos === 'fixed' || pos === 'absolute') && viewportCoverage(el.getBoundingClientRect()) >= 0.15) {
          consider(el, 'semantic');
        }
      });
      if (!found.length) {
        document.body.querySelectorAll('*').forEach((el) => {
          if (getComputedStyle(el).position !== 'fixed' || seen.has(el)) return;
          if (!isVisible(el) || !hasContent(el)) return;
          if (maxZ(el) < 100) return;
          if (viewportCoverage(el.getBoundingClientRect()) >= cfg.minCoverage) consider(el, 'heuristic');
        });
      }
      if (!found.length) return null;

      // Top-most wins: highest z-index, then latest in document order.
      found.sort((a, b) => maxZ(a.el) - maxZ(b.el));
      let best = found[found.length - 1];
      for (const f of found) {
        if (maxZ(f.el) === maxZ(best.el) &&
            (best.el.compareDocumentPosition(f.el) & Node.DOCUMENT_POSITION_FOLLOWING)) best = f;
      }

      const el = best.el;
      let label = el.getAttribute('aria-label') || '';
      if (!label && el.getAttribute('aria-labelledby')) {
        const ref = document.getElementById(el.getAttribute('aria-labelledby'));
        if (ref) label = ref.textContent.trim();
      }
      if (!label) {
        const h = el.querySelector('h1, h2, h3, h4, [role="heading"]');
        if (h) label = h.textContent.trim();
      }
      return {
        el,
        info: {
          kind: best.kind,
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role') || (el.tagName === 'DIALOG' ? 'dialog' : null),
          label: label.replace(/\s+/g, ' ').slice(0, 80),
          coverage: Number(viewportCoverage(best.rect).toFixed(3)),
          rect: { x: best.rect.x, y: best.rect.y, w: best.rect.width, h: best.rect.height },
        },
      };
    }

    const detected = detectModal();
    const modalEl = detected ? detected.el : null;

    // True hit-test occlusion, restricted to blockers that live in a fixed,
    // sticky or top-layer context. That keeps clipped scroll containers and
    // ordinary stacking from hiding refs that are in fact clickable.
    function isOccluded(el, rect) {
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      if (cx < 0 || cy < 0 || cx >= vw || cy >= vh) return false;
      const top = document.elementFromPoint(cx, cy);
      if (!top || top === el || el.contains(top) || top.contains(el)) return false;
      for (let n = top; n && n !== document.documentElement; n = n.parentElement) {
        const pos = getComputedStyle(n).position;
        if (pos === 'fixed' || pos === 'sticky' || n.matches('dialog[open], [aria-modal="true"]')) return true;
      }
      return false;
    }

    function getZIndex(el) {
      let z = 0;
      let current = el;
      while (current && current !== document.body) {
        const style = getComputedStyle(current);
        const zi = parseInt(style.zIndex);
        if (!isNaN(zi) && zi > z) z = zi;
        if (style.position === 'fixed' || style.position === 'sticky') z = Math.max(z, 1000);
        current = current.parentElement;
      }
      return z;
    }

    function buildSelector(el) {
      // Build a robust CSS selector for clicking
      // Priority: id > data-testid > aria > role+name > name > positional
      if (el.id) return '#' + CSS.escape(el.id);
      
      const tag = el.tagName.toLowerCase();
      
      // Stable test attributes (used by many frameworks)
      for (const attr of ['data-testid', 'data-test', 'data-cy', 'data-test-id']) {
        const val = el.getAttribute(attr);
        if (val) return `[${attr}="${val}"]`;
      }
      
      // Aria-label (very stable, set by developers intentionally)
      const ariaLabel = el.getAttribute('aria-label');
      if (ariaLabel) {
        const sel = `${tag}[aria-label="${CSS.escape(ariaLabel)}"]`;
        if (document.querySelectorAll(sel).length === 1) return sel;
      }

      // Role + name combination
      const role = el.getAttribute('role');
      if (role) {
        const name = ariaLabel || el.textContent.trim().substring(0, 50);
        if (name) {
          const sel = `[role="${role}"]`;
          // Only use if unique enough
          if (document.querySelectorAll(sel).length === 1) return sel;
        }
      }

      // Name attribute (forms)
      if (el.getAttribute('name')) return `${tag}[name="${el.getAttribute('name')}"]`;
      
      // href for links (use partial match for stability)
      if (tag === 'a' && el.href) {
        const href = el.getAttribute('href');
        if (href && !href.startsWith('javascript:') && href !== '#') {
          const sel = `a[href="${CSS.escape(href)}"]`;
          if (document.querySelectorAll(sel).length === 1) return sel;
        }
      }

      // Fallback: positional selector (least stable)
      const parent = el.parentElement;
      if (!parent) return tag;
      const siblings = Array.from(parent.children);
      const idx = siblings.indexOf(el) + 1;
      const parentSel = parent.id ? '#' + CSS.escape(parent.id) : buildSelector(parent);
      return parentSel + ' > ' + tag + ':nth-child(' + idx + ')';
    }

    function isInteractive(el) {
      return el.matches(interactiveSelector);
    }

    function domPath(el) {
      const parts = [];
      let current = el;
      while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.body) {
        const tag = current.tagName.toLowerCase();
        let idx = 1;
        let sib = current;
        while ((sib = sib.previousElementSibling)) {
          if (sib.tagName.toLowerCase() === tag) idx++;
        }
        parts.push(`${tag}:${idx}`);
        current = current.parentElement;
      }
      parts.push('body:1');
      return parts.reverse().join('/');
    }

    // Detect tables and extract their structure
    const tableData = new Map();
    document.querySelectorAll('table').forEach(table => {
      const rect = table.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      
      const rows = [];
      table.querySelectorAll('tr').forEach(tr => {
        const cells = [];
        tr.querySelectorAll('td, th').forEach(cell => {
          const cellRect = cell.getBoundingClientRect();
          cells.push({
            x: cellRect.x,
            y: cellRect.y,
            w: cellRect.width,
            h: cellRect.height,
            text: cell.textContent.trim().slice(0, 200),
            isHeader: cell.tagName === 'TH',
            colspan: cell.colSpan || 1,
          });
        });
        if (cells.length > 0) rows.push(cells);
      });
      
      tableData.set(table, {
        rect,
        rows,
        colCount: Math.max(...rows.map(r => r.length), 0),
      });
    });

    // Walk the DOM tree
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
      {
        acceptNode(node) {
          if (node.nodeType === Node.TEXT_NODE) {
            return node.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
          }
          const el = node;
          if (!isVisible(el)) return NodeFilter.FILTER_REJECT;
          // Accept specific non-text elements
          if (el.matches('input, select, textarea, img, hr, br')) {
            return NodeFilter.FILTER_ACCEPT;
          }
          return NodeFilter.FILTER_SKIP;
        }
      }
    );

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const isText = node.nodeType === Node.TEXT_NODE;
      const el = isText ? node.parentElement : node;
      if (!el) continue;

      let rect;
      if (isText) {
        const range = document.createRange();
        range.selectNodeContents(node);
        rect = range.getBoundingClientRect();
      } else {
        rect = el.getBoundingClientRect();
      }
      if (rect.width === 0 && rect.height === 0) continue;

      const tag = el.tagName.toLowerCase();
      const interactive = isInteractive(el);
      const role = el.getAttribute('role') || null;

      let text = '';
      let value = null;
      if (isText) {
        text = node.textContent.trim();
      } else if (tag === 'input') {
        const type = (el.type || 'text').toLowerCase();
        text = el.value || el.placeholder || '';
        value = el.value || '';
      } else if (tag === 'select') {
        const opt = el.options && el.options[el.selectedIndex];
        text = opt ? opt.text : '';
        value = el.value || '';
      } else if (tag === 'textarea') {
        text = el.value || el.placeholder || '';
        value = el.value || '';
      } else if (tag === 'img') {
        text = el.alt || '[img]';
      } else if (tag === 'hr') {
        text = '---';
      }

      // Resolve label for form elements
      let label = '';
      if (!isText && (tag === 'input' || tag === 'select' || tag === 'textarea')) {
        // Strategy 1: <label for="id">
        if (el.id) {
          const labelEl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
          if (labelEl) label = labelEl.textContent.trim().replace(/\s*\*\s*$/, '').trim();
        }
        // Strategy 2: aria-label
        if (!label && el.getAttribute('aria-label')) {
          label = el.getAttribute('aria-label');
        }
        // Strategy 3: wrapping <label>
        if (!label) {
          const parentLabel = el.closest('label');
          if (parentLabel) label = parentLabel.textContent.trim().replace(/\s*\*\s*$/, '').trim();
        }
        // Strategy 4: name attribute as fallback
        if (!label && el.name) {
          label = el.name.replace(/[_\-\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
        }
      }

      // Determine semantic type
      let semantic = 'text';
      const headingMatch = tag.match(/^h(\d)$/);
      if (headingMatch) semantic = 'heading';
      else if (tag === 'a' && el.href) semantic = 'link';
      else if (tag === 'button' || el.getAttribute('role') === 'button') semantic = 'button';
      else if (tag === 'input') {
        const type = (el.type || 'text').toLowerCase();
        if (type === 'checkbox') semantic = 'checkbox';
        else if (type === 'radio') semantic = 'radio';
        else if (type === 'submit' || type === 'button') semantic = 'button';
        else if (type === 'file') semantic = 'file';
        else semantic = 'input';
      }
      else if (tag === 'select') semantic = 'select';
      else if (tag === 'textarea') semantic = 'textarea';
      else if (tag === 'hr') semantic = 'separator';

      // Check for list context
      if (el.closest('li') && semantic === 'text') {
        const li = el.closest('li');
        const liRect = li.getBoundingClientRect();
        if (Math.abs(rect.y - liRect.y) < 5) {
          semantic = 'listitem';
        }
      }

      // Check if inside a table cell
      const closestTd = el.closest('td, th');
      let tableCell = null;
      if (closestTd) {
        const tr = closestTd.closest('tr');
        const table = closestTd.closest('table');
        if (tr && table) {
          tableCell = {
            cellIndex: Array.from(tr.children).indexOf(closestTd),
            rowIndex: Array.from(table.querySelectorAll('tr')).indexOf(tr),
            isHeader: closestTd.tagName === 'TH',
          };
        }
      }

      const parentElement = el.parentElement;
      const parentInteractive = !!(parentElement && parentElement.matches(interactiveSelector));
      const parentPath = parentElement ? domPath(parentElement) : null;

      const inModal = !!(modalEl && modalEl.contains(el));
      results.push({
        text,
        label: label || '',
        role,
        ariaLabel: el.getAttribute('aria-label') || '',
        inputType: tag === 'input' ? (el.type || 'text').toLowerCase() : '',
        inModal,
        occluded: interactive && !inModal && !modalEl && isOccluded(el, rect),
        tag,
        semantic,
        headingLevel: headingMatch ? parseInt(headingMatch[1]) : 0,
        interactive,
        isTextNode: isText,
        checked: !!el.checked,
        selected: !!el.selected,
        disabled: !!el.disabled,
        required: !!el.required,
        expanded: el.getAttribute('aria-expanded') === 'true',
        placeholder: el.getAttribute('placeholder') || null,
        name: el.getAttribute('name') || '',
        alt: el.getAttribute('alt') || '',
        value,
        x: rect.x,
        y: rect.y,
        w: rect.width,
        h: rect.height,
        z: getZIndex(el),
        href: el.href || null,
        selector: buildSelector(el),
        domPath: domPath(el),
        parentPath,
        parentInteractive,
        tableCell,
      });
    }

    // Sort by z-index (back to front), then by document position (y, x)
    results.sort((a, b) => a.z - b.z || a.y - b.y || a.x - b.x);
    return { elements: results, modal: detected ? detected.info : null };
  }, { minCoverage: MODAL_MIN_VIEWPORT_COVERAGE });
}

/**
 * Backward-compatible: just the element list.
 */
async function extractElements(page) {
  return (await extractPage(page)).elements;
}

function stableHash(input) {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash) + input.charCodeAt(i);
    hash |= 0;
  }
  return (hash >>> 0).toString(36);
}

function buildSemanticModel(rawElements, layoutEntries, pageMeta) {
  const layoutByDomPath = new Map();
  for (const item of layoutEntries || []) {
    const key = item.domPath || `${item.selector}|${item.x}|${item.y}`;
    layoutByDomPath.set(key, item);
  }

  const elements = [];
  const byPath = new Map();
  const rawByPath = new Map();
  const identityCounts = new Map();

  for (let i = 0; i < rawElements.length; i++) {
    const el = rawElements[i];
    rawByPath.set(el.domPath, el);
    const name = (el.label || el.text || el.alt || el.name || '').trim();
    const baseSeed = [
      el.semantic || 'unknown',
      el.role || '',
      name.toLowerCase(),
      el.parentPath || '',
      el.domPath || '',
    ].join('|');
    const ordinal = identityCounts.get(baseSeed) || 0;
    identityCounts.set(baseSeed, ordinal + 1);
    const id = `e_${stableHash(`${baseSeed}|${ordinal}`).slice(0, 8)}`;

    const layoutKey = el.domPath || `${el.selector}|${el.x}|${el.y}`;
    const layout = layoutByDomPath.get(layoutKey);
    const semanticEl = {
      id,
      type: el.semantic || 'text',
      role: el.role || null,
      name: name || null,
      text: el.text || null,
      value: el.value ?? null,
      href: el.href || null,
      placeholder: el.placeholder || null,
      checked: typeof el.checked === 'boolean' ? el.checked : null,
      selected: typeof el.selected === 'boolean' ? el.selected : null,
      disabled: !!el.disabled,
      required: !!el.required,
      expanded: !!el.expanded,
      visible: true,
      parent_id: null,
      children: [],
      grid_ref: layout && layout.ref !== null ? layout.ref : null,
      grid_bounds: layout ? {
        row: layout.row,
        col_start: layout.colStart,
        col_end: layout.colEnd,
      } : null,
      selector: el.selector,
      path: el.domPath,
      // Future hooks: action routing and structural diff matching.
      actions: el.interactive ? ['click'] : [],
    };

    if (semanticEl.type === 'input' || semanticEl.type === 'textarea' || semanticEl.type === 'select') {
      semanticEl.actions.push('type');
    }
    if (semanticEl.type === 'select') {
      semanticEl.actions.push('select');
    }

    byPath.set(el.domPath, semanticEl);
    elements.push(semanticEl);
  }

  for (const el of elements) {
    const raw = rawByPath.get(el.path);
    const parentPath = raw ? raw.parentPath : null;
    if (!parentPath) continue;
    const parent = byPath.get(parentPath);
    if (parent) {
      el.parent_id = parent.id;
      parent.children.push(el.id);
    }
  }

  return {
    mode: 'semantic',
    url: pageMeta.url || null,
    title: pageMeta.title || null,
    elements,
  };
}

/**
 * Detect row boundaries — groups of elements that share the same Y position
 * This prevents text from different elements on the same visual line from overlapping
 */
function groupByRows(elements, charH) {
  const rows = [];
  let currentRow = [];
  let currentY = -Infinity;
  const threshold = charH * 0.4; // elements within 40% of line height are on the same row

  for (const el of elements) {
    if (Math.abs(el.y - currentY) > threshold && currentRow.length > 0) {
      rows.push(currentRow);
      currentRow = [];
    }
    currentRow.push(el);
    currentY = el.y;
  }
  if (currentRow.length > 0) rows.push(currentRow);
  return rows;
}

/**
 * Build the display string for an element.
 *
 * `ref === null` means "no marker". For a static element that is the norm; for
 * an *interactive* element it means the element is occluded (behind a modal or
 * a fixed overlay). Those render inside ⟨…⟩ so the agent can see the thing
 * exists but knows it cannot be clicked right now.
 *
 * `cols` is the effective grid width (used for heading rules). `ctx.sepCols`,
 * when given, is the pre-computed width of a separator in grid columns.
 */
function formatElement(el, ref, cols, startCol, charW, ctx = {}) {
  const blocked = el.interactive && ref === null;
  switch (el.semantic) {
    case 'heading': {
      const bar = el.headingLevel <= 2 ? '═' : '─';
      const prefix = ref !== null ? `[${ref}]` : '';
      const title = el.text.toUpperCase();
      // The rule normally fills to the right edge. If another cell follows on
      // this row it may only fill the room before that cell (ctx.avail), or a
      // multi-column row of headings would shove every later column sideways.
      const toEdge = cols - startCol - title.length - 6;
      const toNeighbour = ctx.avail != null ? ctx.avail - (title.length + 4 + prefix.length) : toEdge;
      return `${prefix}${bar.repeat(2)} ${title} ${bar.repeat(Math.max(2, Math.min(toEdge, toNeighbour)))}`;
    }
    case 'link':
      return blocked ? el.text : `[${ref}]${el.text}`;
    case 'button':
      return blocked ? `⟨${el.text}⟩` : `[${ref} ${el.text}]`;
    case 'input': {
      const w = Math.min(25, Math.max(5, Math.round(el.w / charW) - 6));
      const body = el.text || '_'.repeat(w);
      return blocked ? `⟨${body}⟩` : `[${ref}:${body}]`;
    }
    case 'textarea': {
      const w = Math.min(40, Math.max(5, Math.round(el.w / charW) - 6));
      const body = el.text || '_'.repeat(w);
      return blocked ? `⟨${body}⟩` : `[${ref}:${body}]`;
    }
    case 'checkbox':
      return blocked ? `⟨${el.checked ? 'X' : ' '}⟩ ${el.text}` : `[${ref}:${el.checked ? 'X' : ' '}] ${el.text}`;
    case 'radio':
      return blocked ? `⟨${el.checked ? '●' : '○'}⟩ ${el.text}` : `[${ref}:${el.checked ? '●' : '○'}] ${el.text}`;
    case 'select':
      return blocked ? `⟨▼ ${el.text}⟩` : `[${ref}:▼ ${el.text}]`;
    case 'file':
      return blocked ? `⟨📎 ${el.text || 'Choose file'}⟩` : `[${ref}:📎 ${el.text || 'Choose file'}]`;
    case 'separator': {
      const width = ctx.sepCols !== undefined
        ? ctx.sepCols
        : Math.min(cols - startCol, Math.round(el.w / charW));
      return '─'.repeat(Math.max(3, width));
    }
    case 'listitem':
      return (ref !== null ? `[${ref}]` : '') + `• ${el.text}`;
    default:
      return (ref !== null ? `[${ref}]` : '') + el.text;
  }
}

/**
 * Render extracted elements into a text grid.
 *
 * Strategy:
 * 1. Build a column map. compactGrid (default): empty gutters wider than 2
 *    columns collapse to `gutterWidth`, globally and monotonically, so
 *    alignment between rows survives. compactGrid:false: the legacy linear
 *    projection (col = x / charW) plus proportional blank rows.
 * 2. Group elements into visual rows (same Y position ± threshold)
 * 3. Within each row, sort by X and lay out left-to-right. A label wider than
 *    its slot pushes later cells right, using the whitespace that collapsing
 *    freed — it is never clipped (overflow > truncation).
 * 4. Vertical gaps become at most one blank row (compact) or proportional
 *    blank rows (strict).
 *
 * @param {object} [options]
 * @param {boolean} [options.compactGrid=true]
 * @param {number}  [options.gutterWidth=2]
 * @param {boolean} [options.includeLayout=false]
 * @param {string}  [options.pageUrl]       used to shorten hrefs in the legend
 * @param {{assign:(key:string)=>number}} [options.refAllocator] stable refs
 */
function renderGrid(elements, cols, charW, charH, scrollY = 0, options = {}) {
  const {
    includeLayout = false,
    compactGrid = true,
    gutterWidth = DEFAULT_GUTTER_WIDTH,
    pageUrl = null,
    refAllocator = null,
  } = options;

  const elementMap = {};
  const refSources = [];
  const lines = []; // output lines as strings
  const layout = [];
  let refCount = 0;
  let occludedCount = 0;

  // Filter to viewport (vertically — allow overflow below)
  const visible = elements.filter(el => {
    const adjY = el.y - scrollY;
    return adjY + el.h >= 0; // don't filter bottom — allow overflow
  });

  // Column map from every element's horizontal occupancy.
  const probe = visible.map(el => ({
    x: el.x,
    w: el.w,
    semantic: el.semantic,
    displayWidth: formatElement(el, el.interactive && !el.occluded ? 0 : null, cols, 0, charW).length,
  }));
  const colMap = buildColumnMap(probe, charW, { gutterWidth, compact: compactGrid });

  // Heading rules fill the *compacted* width rather than the nominal one.
  const effCols = compactGrid ? Math.min(cols, Math.max(20, Math.ceil(colMap.widthCols))) : cols;

  // Group into visual rows
  const visualRows = groupByRows(visible, charH);
  let prevBottom = null;

  for (const rowElements of visualRows) {
    // Vertical whitespace between this row and the previous one.
    const rowTop = rowElements.reduce((m, e) => Math.min(m, e.y), Infinity);
    const rowBottom = rowElements.reduce((m, e) => Math.max(m, e.y + e.h), -Infinity);
    if (prevBottom !== null && lines.length > 0) {
      const blanks = blankRowsBetween(rowTop - prevBottom, charH, compactGrid);
      for (let b = 0; b < blanks; b++) lines.push('');
    }
    prevBottom = rowBottom;

    const rowIndex = lines.length;
    // Sort elements in this row by X position (left to right)
    rowElements.sort((a, b) => a.x - b.x);

    // Build this row's text by placing each element at its column position
    let line = '';
    let cursor = 0; // current character position in the line

    for (let idx = 0; idx < rowElements.length; idx++) {
      const el = rowElements[idx];
      const targetCol = Math.max(0, Math.round(colMap.map(el.x)));
      // Room before the next cell on this row (keeping a 2-column gutter), if any.
      const next = rowElements[idx + 1];
      const avail = next ? Math.round(colMap.map(next.x)) - targetCol - 2 : null;

      // Assign ref for interactive, unoccluded elements
      let ref = null;
      if (el.interactive && el.occluded) {
        occludedCount++;
      } else if (el.interactive) {
        ref = refAllocator ? refAllocator.assign(refKey(el)) : refCount;
        refCount++;
        elementMap[ref] = {
          selector: el.selector,
          tag: el.tag,
          semantic: el.semantic,
          href: el.href,
          text: el.text,
          label: el.label || '',
          role: el.role || null,
          ariaLabel: el.ariaLabel || '',
          inputType: el.inputType || '',
          placeholder: el.placeholder || null,
          value: el.value ?? null,
          checked: !!el.checked,
          disabled: !!el.disabled,
          required: !!el.required,
          x: el.x,
          y: el.y,
        };
      }

      const sepCols = compactGrid && el.semantic === 'separator'
        ? Math.round(colMap.map(el.x + el.w) - colMap.map(el.x))
        : undefined;
      const display = formatElement(el, ref, effCols, targetCol, charW, { sepCols, avail });
      if (!display) continue;

      let startCol = cursor;
      if (targetCol > cursor) {
        // Pad with spaces to reach the target column
        line += ' '.repeat(targetCol - cursor);
        cursor = targetCol;
        startCol = cursor;
      } else if (cursor > 0 && targetCol <= cursor) {
        // Elements overlap — add a single space separator
        line += ' ';
        cursor += 1;
        startCol = cursor;
      }

      line += display;
      cursor += display.length;

      if (ref !== null) refSources.push({ ref, el, cell: display });

      if (includeLayout) {
        layout.push({
          ref,
          row: rowIndex,
          colStart: startCol,
          colEnd: cursor - 1,
          selector: el.selector,
          domPath: el.domPath,
          semantic: el.semantic,
          x: el.x,
          y: el.y,
        });
      }
    }

    lines.push(line.trimEnd());
  }

  // Remove trailing empty lines
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  const view = lines.join('\n');
  const result = {
    view,
    lines,
    elements: elementMap,
    legend: buildLegend(refSources, { pageUrl, viewText: view }),
    meta: {
      cols,
      rows: lines.length,
      scrollY,
      totalRefs: refCount,
      occludedRefs: occludedCount,
      charW,
      charH,
      compactGrid,
      gutterWidth: compactGrid ? gutterWidth : null,
    },
  };
  if (includeLayout) result.layout = layout;
  return result;
}

function describeRefRange(elementMap) {
  const refs = Object.keys(elementMap).map(Number).sort((a, b) => a - b);
  if (!refs.length) return 'none';
  return refs.length === 1 ? String(refs[0]) : `${refs[0]}-${refs[refs.length - 1]}`;
}

/**
 * Render with an active modal in isolation: the modal's grid first inside a
 * labelled boundary, then a summary of the (inert) background. Background
 * interactive elements get no refs, so the agent cannot try invalid clicks.
 */
function renderWithModal(elements, modal, cols, charW, charH, scrollY, gridOptions, backgroundLines, hideBackground) {
  const inside = elements.filter(el => el.inModal);
  const outside = elements
    .filter(el => !el.inModal)
    .map(el => (el.interactive ? { ...el, occluded: true } : el));

  const modalGrid = renderGrid(inside, cols, charW, charH, scrollY, gridOptions);
  const bgGrid = renderGrid(outside, cols, charW, charH, scrollY, { ...gridOptions, includeLayout: false, refAllocator: null });

  const label = modal.label ? ` "${modal.label}"` : '';
  const refsRange = describeRefRange(modalGrid.elements);
  const out = [`=== ACTIVE MODAL${label} [refs=${refsRange}] ===`];
  const modalOffset = out.length;
  out.push(...modalGrid.lines);
  out.push('=== END MODAL ===');

  const bgText = bgGrid.lines.filter(l => l.trim());
  if (hideBackground || !bgText.length) {
    out.push(`=== BACKGROUND hidden (${bgText.length} lines, inactive while modal is open) ===`);
  } else {
    out.push('=== BACKGROUND (inactive while modal is open; no refs) ===');
    out.push(...bgText.slice(0, backgroundLines));
    if (bgText.length > backgroundLines) {
      out.push(`… ${bgText.length - backgroundLines} more background lines hidden`);
    }
  }

  const layout = (modalGrid.layout || []).map(entry => ({ ...entry, row: entry.row + modalOffset }));
  const suppressed = outside.filter(el => el.interactive).length;

  return {
    view: out.join('\n'),
    lines: out,
    elements: modalGrid.elements,
    legend: modalGrid.legend,
    layout,
    meta: {
      ...modalGrid.meta,
      rows: out.length,
      occludedRefs: suppressed,
      modal: {
        kind: modal.kind,
        role: modal.role,
        label: modal.label || null,
        refs: refsRange,
        backgroundElements: outside.length,
        suppressedRefs: suppressed,
      },
    },
  };
}

/**
 * Main render function: page → text grid
 *
 * @param {object} [options]
 * @param {number}  [options.cols=120]
 * @param {number}  [options.scrollY=0]
 * @param {boolean} [options.compactGrid=true]    elastic columns / collapsed whitespace
 * @param {number}  [options.gutterWidth=2]       collapsed gutter width, in columns
 * @param {boolean} [options.isolateModals=true]  render an active modal in isolation
 * @param {number}  [options.backgroundLines=5]   background lines kept under a modal
 * @param {boolean} [options.hideBackground=false] omit the background summary entirely
 * @param {{assign:(key:string)=>number}} [options.refAllocator] stable refs across snapshots
 * @param {string}  [options.pageUrl]
 */
async function render(page, options = {}) {
  const {
    cols = 120,
    scrollY = 0,
    compactGrid = true,
    gutterWidth = DEFAULT_GUTTER_WIDTH,
    isolateModals = true,
    backgroundLines = 5,
    hideBackground = false,
    refAllocator = null,
    pageUrl = null,
  } = options;
  const startMs = Date.now();

  // Measure actual font metrics from the page
  const metrics = await measureCharSize(page);
  const charW = metrics.charW;
  const charH = metrics.charH;

  const { elements, modal } = await extractPage(page);
  const gridOptions = { includeLayout: true, compactGrid, gutterWidth, pageUrl, refAllocator };

  let gridResult;
  if (isolateModals && modal) {
    gridResult = renderWithModal(elements, modal, cols, charW, charH, scrollY, gridOptions, backgroundLines, hideBackground);
  } else {
    // Occlusion suppression belongs to isolation; without it, render as-is.
    const flat = isolateModals ? elements : elements.map(el => (el.occluded ? { ...el, occluded: false } : el));
    gridResult = renderGrid(flat, cols, charW, charH, scrollY, gridOptions);
  }

  const result = {
    view: gridResult.view,
    elements: gridResult.elements,
    legend: gridResult.legend,
    meta: gridResult.meta,
  };

  // Add stats to meta
  result.meta.stats = {
    totalElements: elements.length,
    interactiveElements: result.meta.totalRefs,
    renderMs: Date.now() - startMs,
  };

  result.semantic = buildSemanticModel(elements, gridResult.layout || [], result.meta);

  return result;
}

module.exports = {
  render,
  extractElements,
  extractPage,
  renderGrid,
  renderWithModal,
  formatElement,
  measureCharSize,
  buildSemanticModel,
};
