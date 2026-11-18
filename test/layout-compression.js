#!/usr/bin/env node
/**
 * TextWeb Test Suite — Adaptive Column Compression
 *
 * Part A/B are pure (synthetic elements, no browser). Part C renders a real
 * widescreen fixture and compares compact vs strict proportional layout.
 */

const path = require('path');
const { buildColumnMap, blankRowsBetween } = require('../src/grid-layout');
const { renderGrid } = require('../src/renderer');
const { AgentBrowser } = require('../src/browser');

const FIXTURE = `file://${path.join(__dirname, 'fixtures', 'multicolumn.html')}`;

let passed = 0;
let failed = 0;

function assert(condition, name) {
  if (condition) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    console.error(`  ❌ ${name}`);
  }
}

const close = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;

// A synthetic text element (what extractElements would produce).
function textEl(text, x, y, w, extra = {}) {
  return {
    text, label: '', tag: 'span', semantic: 'text', headingLevel: 0, interactive: false,
    x, y, w, h: 16, z: 0, href: null, selector: 'span', domPath: `p/${text}/${x}/${y}`,
    ...extra,
  };
}
function linkEl(text, x, y, w) {
  return textEl(text, x, y, w, { tag: 'a', semantic: 'link', interactive: true, href: `https://e.test/${text}` });
}

const CHAR_W = 10;
const CHAR_H = 16;

function lineOf(lines, needle) {
  return lines.find((l) => l.includes(needle));
}

// ─── Part A: column map ──────────────────────────────────────────────────────

function testGutterCollapse() {
  console.log('\n[map] gutters wider than 2 columns collapse to the gutter width');
  const items = [
    { x: 240, w: 80, semantic: 'text' }, // 8 cols of ink
    { x: 900, w: 80, semantic: 'text' }, // 66 col gap before it
  ];
  const { map, gutters } = buildColumnMap(items, 10, {});
  assert(close(map(240), 0), 'leading margin collapses to column 0');
  assert(close(map(900), 8 + 2), 'a 58-column gutter collapses to the default 2');
  assert(gutters.length === 1 && gutters[0].collapsedCols === 2, 'one gutter reported, collapsed to 2');
}

function testSmallGapsUntouched() {
  console.log('\n[map] gaps of <= 2 columns are ordinary spacing');
  const items = [
    { x: 0, w: 80, semantic: 'text' },
    { x: 100, w: 80, semantic: 'text' }, // 20px = exactly 2 cols
  ];
  const { map } = buildColumnMap(items, 10, {});
  assert(close(map(100), 10), 'a 2-column gap is left exactly as it was');
}

function testConfigurableGutter() {
  console.log('\n[map] gutterWidth is configurable and never expands a gap');
  const items = [
    { x: 0, w: 100, semantic: 'text' },
    { x: 600, w: 100, semantic: 'text' }, // 50 col gap
  ];
  assert(close(buildColumnMap(items, 10, { gutterWidth: 4 }).map(600), 10 + 4), 'gutterWidth 4 → 4 columns');
  assert(close(buildColumnMap(items, 10, { gutterWidth: 0 }).map(600), 10), 'gutterWidth 0 → adjacent');

  const narrow = [
    { x: 0, w: 100, semantic: 'text' },
    { x: 130, w: 100, semantic: 'text' }, // 3-col gap, > 2 so it is a gutter
  ];
  assert(close(buildColumnMap(narrow, 10, { gutterWidth: 6 }).map(130), 13), 'a 3-col gap is not widened to a 6-col gutter');
}

function testAlignmentPreserved() {
  console.log('\n[map] monotone and global, so cross-row alignment survives');
  const items = [
    { x: 100, w: 100, semantic: 'text' }, { x: 500, w: 100, semantic: 'text' }, { x: 900, w: 100, semantic: 'text' },
    { x: 100, w: 60, semantic: 'text' },  { x: 500, w: 60, semantic: 'text' },  { x: 900, w: 60, semantic: 'text' },
  ];
  const { map } = buildColumnMap(items, 10, {});
  const xs = [0, 100, 150, 199, 350, 500, 700, 900, 1000, 1100];
  const cols = xs.map(map);
  assert(cols.every((c, i) => i === 0 || c >= cols[i - 1]), 'column map is monotone non-decreasing');
  assert(map(100) < map(500) && map(500) < map(900), 'left < centre < right is preserved');
}

function testStrictIsLinear() {
  console.log('\n[map] compact:false is the legacy linear projection');
  const { map } = buildColumnMap([{ x: 240, w: 80 }, { x: 900, w: 80 }], 10, { compact: false });
  assert(close(map(240), 24) && close(map(900), 90), 'col = x / charW');
}

function testBlankRows() {
  console.log('\n[rows] vertical whitespace → blank rows');
  assert(blankRowsBetween(0, 16, true) === 0, 'no gap → no blank row');
  assert(blankRowsBetween(6, 16, true) === 0, 'normal line spacing → no blank row');
  assert(blankRowsBetween(20, 16, true) === 1, 'a real gap → one blank row');
  assert(blankRowsBetween(2000, 16, true) === 1, 'a huge gap still collapses to at most one');
  assert(blankRowsBetween(48, 16, false) === 3, 'strict mode is proportional');
}

// ─── Part B: renderGrid on synthetic elements ────────────────────────────────

function threeColumnRows() {
  // Three columns at x=100/500/900 across three rows.
  const els = [];
  [0, 20, 40].forEach((y, r) => {
    els.push(textEl(`L${r}`, 100, y, 20));
    els.push(textEl(`C${r}`, 500, y, 20));
    els.push(textEl(`R${r}`, 900, y, 20));
  });
  return els;
}

function testMultiColumnCompression() {
  console.log('\n[grid] multi-column layout compresses but stays aligned');
  const els = threeColumnRows();
  const compact = renderGrid(els, 120, CHAR_W, CHAR_H, 0, { compactGrid: true });
  const strict = renderGrid(els, 120, CHAR_W, CHAR_H, 0, { compactGrid: false });

  const widest = (r) => Math.max(...r.lines.map((l) => l.length));
  assert(widest(compact) < widest(strict) / 3, `compact is far narrower (${widest(compact)} vs ${widest(strict)} cols)`);

  const colOf = (res, n) => res.lines.find((l) => l.includes(n)).indexOf(n);
  assert(colOf(compact, 'L0') === colOf(compact, 'L2'), 'left column aligned across rows');
  assert(colOf(compact, 'C0') === colOf(compact, 'C2'), 'centre column aligned across rows');
  assert(colOf(compact, 'R0') === colOf(compact, 'R2'), 'right column aligned across rows');
  assert(colOf(compact, 'L0') < colOf(compact, 'C0') && colOf(compact, 'C0') < colOf(compact, 'R0'), 'left < centre < right');
  assert(colOf(compact, 'C0') - (colOf(compact, 'L0') + 2) === 2, 'inter-column gutter is exactly 2 spaces');
  assert(colOf(strict, 'C0') === 50 && colOf(strict, 'R0') === 90, 'strict mode keeps the proportional columns');
  assert(compact.meta.compactGrid === true && strict.meta.compactGrid === false, 'meta reports the layout mode');
}

function testTextExpansion() {
  console.log('\n[grid] long labels expand into the freed space instead of being clipped');
  const label = 'Documentation overview and getting started guide';
  const els = [
    linkEl(label, 100, 0, 100),   // 10 cols of pixels, 48+ chars of text
    linkEl('Next', 400, 0, 40),
    linkEl('Other', 100, 20, 50),
    linkEl('More', 400, 20, 40),
  ];
  const { lines } = renderGrid(els, 120, CHAR_W, CHAR_H, 0, { compactGrid: true });
  const row = lineOf(lines, 'Documentation');
  assert(row.includes(`[0]${label}`), 'full label is present, unclipped');
  assert(!row.includes('…'), 'no ellipsis / truncation marker');
  assert(row.indexOf('[1]Next') > row.indexOf(label) + label.length, 'the next cell follows after the full label');
  assert(/\S {1,}\[1\]Next/.test(row), 'the next cell is separated by whitespace, not overlapped');
  assert(lines.length === 2, 'rows are not split or wrapped');
}

function testVerticalCollapse() {
  console.log('\n[grid] consecutive blank rows collapse to at most one');
  const els = [textEl('top', 0, 0, 30), textEl('middle', 0, 400, 60), textEl('bottom', 0, 1200, 60)];
  const compact = renderGrid(els, 120, CHAR_W, CHAR_H, 0, { compactGrid: true });
  const strict = renderGrid(els, 120, CHAR_W, CHAR_H, 0, { compactGrid: false });

  const maxBlankRun = (lines) => {
    let run = 0; let max = 0;
    for (const l of lines) { run = l.trim() === '' ? run + 1 : 0; max = Math.max(max, run); }
    return max;
  };
  assert(maxBlankRun(compact.lines) === 1, 'compact: a 1200px gap becomes exactly one blank row');
  assert(compact.lines.filter((l) => l.trim()).length === 3, 'compact: content rows are all kept');
  assert(maxBlankRun(strict.lines) > 10, 'strict: the same gap stays proportional');
}

function testHeadingRuleStopsAtNeighbour() {
  console.log('\n[grid] a heading rule stops before the next cell on its row');
  const els = [
    textEl('Left', 100, 0, 40, { tag: 'h2', semantic: 'heading', headingLevel: 2 }),
    textEl('Right', 500, 0, 50, { tag: 'h2', semantic: 'heading', headingLevel: 2 }),
    textEl('under-left', 100, 20, 200),   // a column wide enough to hold its heading
    textEl('under-right', 500, 20, 90),
  ];
  const { lines } = renderGrid(els, 120, CHAR_W, CHAR_H, 0, { compactGrid: true });
  const head = lines.find((l) => l.includes('LEFT'));
  const body = lines.find((l) => l.includes('under-left'));
  assert(head.indexOf('══ RIGHT') === body.indexOf('under-right'), 'right heading stays above the right column');
  assert(/═ {2}══ RIGHT/.test(head), 'exactly the 2-column gutter separates the rules');
}

function testHeadingFillsCompactWidth() {
  console.log('\n[grid] heading rules fill the compacted width, not the nominal one');
  const heading = textEl('Title', 100, 0, 60, { tag: 'h1', semantic: 'heading', headingLevel: 1 });
  const body = textEl('Some body text', 100, 40, 140);
  const compact = renderGrid([heading, body], 120, CHAR_W, CHAR_H, 0, { compactGrid: true });
  const strict = renderGrid([heading, body], 120, CHAR_W, CHAR_H, 0, { compactGrid: false });
  assert(compact.lines[0].length < 40, `compact heading rule is short (${compact.lines[0].length} chars)`);
  assert(strict.lines[0].length >= 100, 'strict heading rule runs to the nominal width');
}

// ─── Part C: real widescreen render ──────────────────────────────────────────

async function testWidescreenFixture() {
  console.log('\n[browser] widescreen fixture: compact vs strict');
  const compactBrowser = new AgentBrowser({ cols: 120 });
  const strictBrowser = new AgentBrowser({ cols: 120, compactGrid: false });
  try {
    const c = await compactBrowser.navigate(FIXTURE);
    const s = await strictBrowser.navigate(FIXTURE);

    const widest = (r) => Math.max(...r.view.split('\n').map((l) => l.length));
    assert(c.meta.compactGrid === true, 'compactGrid defaults to true');
    assert(s.meta.compactGrid === false, 'compactGrid:false is honoured');
    assert(widest(c) < widest(s) - 40, `compact is much narrower (${widest(c)} vs ${widest(s)} cols)`);
    assert(c.view.length < s.view.length * 0.8, `compact output is smaller (${c.view.length} vs ${s.view.length} chars)`);

    for (const label of ['Home', 'Pricing', 'Sign in', 'Alpha', 'Documentation overview and getting started', 'Careers', 'Contact']) {
      assert(c.view.includes(label), `compact keeps label verbatim: "${label}"`);
    }
    assert(Object.keys(c.elements).length === Object.keys(s.elements).length, 'same interactive elements in both modes');

    // Left / centre / right nav relationship survives compression.
    const navLine = c.view.split('\n').find((l) => l.includes('Home'));
    assert(
      navLine.indexOf('Home') < navLine.indexOf('Pricing') && navLine.indexOf('Pricing') < navLine.indexOf('Sign in'),
      'nav order Home < Pricing < Sign in preserved'
    );

    // The three column headings still line up with their link lists.
    const lines = c.view.split('\n');
    const headRow = lines.find((l) => l.includes('PRODUCTS'));
    assert(headRow && headRow.indexOf('PRODUCTS') < headRow.indexOf('COMPANY') && headRow.indexOf('COMPANY') < headRow.indexOf('SUPPORT'), 'three column headings stay in order');
    const alphaRow = lines.find((l) => l.includes('Alpha'));
    assert(alphaRow.includes('About us') && alphaRow.includes('Help center'), 'first link row keeps all three columns side by side');

    // Each heading sits directly above its own column of links. (A heading rule
    // that ran to the right edge used to shove COMPANY/SUPPORT out of line.)
    const headCol = (t) => headRow.indexOf(`══ ${t}`);
    assert(headCol('PRODUCTS') === alphaRow.indexOf('[3]Alpha'), 'PRODUCTS is aligned over its links');
    assert(headCol('COMPANY') === alphaRow.indexOf('[4]About us'), 'COMPANY is aligned over its links');
    assert(headCol('SUPPORT') === alphaRow.indexOf('[5]Help center'), 'SUPPORT is aligned over its links');
    assert(widest(c) < 80, `compact grid fits comfortably (${widest(c)} cols)`);

    // Per-call override beats the session default.
    const overridden = await compactBrowser.snapshot({ compactGrid: false });
    assert(overridden.view === s.view, 'snapshot({compactGrid:false}) equals a strict-mode session render');
    const backAgain = await compactBrowser.snapshot();
    assert(backAgain.view === c.view, 'the default is unaffected by a one-off override');

    // gutterWidth is plumbed end to end.
    const wide = await compactBrowser.snapshot({ gutterWidth: 6 });
    assert(widest(wide) > widest(c), 'a larger gutterWidth widens the compact grid');
    assert(wide.meta.gutterWidth === 6, 'meta reports gutterWidth');
  } finally {
    await compactBrowser.close();
    await strictBrowser.close();
  }
}

async function run() {
  console.log('TextWeb Test Suite - Adaptive Column Compression');

  testGutterCollapse();
  testSmallGapsUntouched();
  testConfigurableGutter();
  testAlignmentPreserved();
  testStrictIsLinear();
  testBlankRows();
  testMultiColumnCompression();
  testTextExpansion();
  testVerticalCollapse();
  testHeadingRuleStopsAtNeighbour();
  testHeadingFillsCompactWidth();
  await testWidescreenFixture();

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
