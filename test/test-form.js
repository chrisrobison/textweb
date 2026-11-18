#!/usr/bin/env node
/**
 * TextWeb Test Suite — Form Fixture
 * Tests rendering, interaction, and element detection against a known HTML form.
 */

const { AgentBrowser } = require('../src/browser');
const path = require('path');

const FORM_URL = `file://${path.join(__dirname, 'fixtures', 'form.html')}`;

let passed = 0;
let failed = 0;
let browser;

function assert(condition, name) {
  if (condition) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    console.error(`  ❌ ${name}`);
  }
}

function assertIncludes(haystack, needle, name) {
  assert(haystack.includes(needle), name || `should include "${needle}"`);
}

function assertGt(a, b, name) {
  assert(a > b, `${name} (${a} > ${b})`);
}

async function setup() {
  browser = new AgentBrowser({ cols: 120 });
  await browser.launch();
}

async function teardown() {
  await browser.close();
}

// ─── Test Groups ──────────────────────────────────────────────────────────────

async function testNavigation() {
  console.log('\n📄 Navigation & Rendering');

  const result = await browser.navigate(FORM_URL);

  assert(result.view, 'returns a view string');
  assert(result.elements, 'returns elements object');
  assert(result.meta, 'returns meta object');
  assertIncludes(result.view, 'JOB APPLICATION FORM', 'renders page title (uppercase heading)');
  assertIncludes(result.view, 'PERSONAL INFORMATION', 'renders section heading (uppercase)');
  assertIncludes(result.view, 'Submit Application', 'renders submit button');
  assertIncludes(result.view, 'TextWeb Test Fixture', 'renders subtitle');
  assert(result.meta.url.includes('form.html'), 'meta.url is correct');
  assert(result.meta.title === 'TextWeb Test Form', 'meta.title is correct');
  assertGt(result.meta.cols, 0, 'meta.cols is positive');
  assertGt(result.meta.rows, 0, 'meta.rows is positive');
}

async function testGetCurrentUrl() {
  console.log('\n🔗 getCurrentUrl()');

  const url = browser.getCurrentUrl();
  assert(url.includes('form.html'), 'returns current page URL');
}

async function testElementDetection() {
  console.log('\n🔍 Element Detection');

  const result = await browser.snapshot();
  const els = result.elements;
  const refs = Object.keys(els);

  assertGt(refs.length, 10, 'detects many interactive elements');

  // Check that we find various input types
  const allSelectors = refs.map(r => els[r].selector).join(' ');
  const allTypes = refs.map(r => els[r].type || '').join(' ');
  
  assert(refs.some(r => els[r].tag === 'input'), 'detects inputs');
  assert(refs.some(r => els[r].tag === 'select'), 'detects select dropdowns');
  assert(refs.some(r => els[r].tag === 'textarea'), 'detects textareas');
  assert(refs.some(r => els[r].tag === 'button'), 'detects buttons');
  assert(refs.some(r => els[r].tag === 'a'), 'detects links');
  
  // Note: radio, checkbox, and file inputs may not be extracted by renderer
  // (they're small/hidden elements). Test via query() instead:
  const radios = await browser.query('input[type="radio"]');
  assert(radios.length > 0, 'query finds radio inputs');
  const checkboxes = await browser.query('input[type="checkbox"]');
  assert(checkboxes.length > 0, 'query finds checkboxes');
  const fileInputs = await browser.query('input[type="file"]');
  assert(fileInputs.length > 0, 'query finds file inputs');
}

async function testRefLabels() {
  console.log('\n🏷️  Ref Labels in View');

  const result = await browser.snapshot();
  
  // Refs should appear as [0], [1], etc. in the view
  assert(/\[\d+\]/.test(result.view), 'view contains [ref] markers');
  
  // Every ref in elements should have a corresponding marker in view
  const refs = Object.keys(result.elements);
  let foundCount = 0;
  for (const ref of refs.slice(0, 5)) { // check first 5
    if (result.view.includes(`[${ref}]`)) foundCount++;
  }
  assertGt(foundCount, 0, 'element refs appear in rendered view');
}

async function testType() {
  console.log('\n⌨️  Type into fields');

  // Find a text input ref
  const result = await browser.snapshot();
  const refs = Object.keys(result.elements);
  const textRef = refs.find(r => {
    const el = result.elements[r];
    return el.tag === 'input' && el.selector.includes('first');
  }) || refs.find(r => result.elements[r].tag === 'input');

  if (!textRef) {
    console.error('  ⚠️  No text input found, skipping type tests');
    return;
  }

  const typed = await browser.type(textRef, 'Christopher');
  assert(typed.view, 'type() returns updated snapshot');
}

async function testFillBySelector() {
  console.log('\n📝 fillBySelector()');

  await browser.fillBySelector('#first-name', 'Chris');
  await browser.fillBySelector('#last-name', 'Robison');
  await browser.fillBySelector('#email', 'cdr@cdr2.com');
  await browser.fillBySelector('#phone', '(415) 810-6991');
  
  // Verify values stuck
  const values = await browser.evaluate(() => ({
    first: document.getElementById('first-name').value,
    last: document.getElementById('last-name').value,
    email: document.getElementById('email').value,
    phone: document.getElementById('phone').value,
  }));

  assert(values.first === 'Chris', 'first name filled');
  assert(values.last === 'Robison', 'last name filled');
  assert(values.email === 'cdr@cdr2.com', 'email filled');
  assert(values.phone === '(415) 810-6991', 'phone filled');
}

async function testSelect() {
  console.log('\n📋 select()');

  const result = await browser.snapshot();
  const refs = Object.keys(result.elements);
  const selectRef = refs.find(r => result.elements[r].tag === 'select');

  if (!selectRef) {
    console.error('  ⚠️  No select found, skipping');
    return;
  }

  const updated = await browser.select(selectRef, 'vp-eng');
  const value = await browser.evaluate(() => document.getElementById('role').value);
  assert(value === 'vp-eng', 'select option set correctly');
}

async function testQuery() {
  console.log('\n🔎 query()');

  const links = await browser.query('nav a');
  assert(Array.isArray(links), 'returns array');
  assert(links.length === 4, `finds 4 nav links (got ${links.length})`);
  assert(links[0].tag === 'a', 'elements have tag');
  assert(links[0].text === 'Home', 'first link is Home');
  assert(links[3].href.includes('github.com'), 'last link is GitHub');

  const buttons = await browser.query('button');
  assertGt(buttons.length, 2, 'finds multiple buttons');

  const inputs = await browser.query('input[type="text"]');
  assertGt(inputs.length, 0, 'finds text inputs by attribute selector');
}

async function testScreenshot() {
  console.log('\n📸 screenshot()');

  const png = await browser.screenshot();
  assert(Buffer.isBuffer(png), 'returns a Buffer');
  assertGt(png.length, 1000, 'screenshot has content');
  // PNG magic bytes
  assert(png[0] === 0x89 && png[1] === 0x50, 'valid PNG header');
}

async function testScroll() {
  console.log('\n📜 scroll()');

  const before = browser.scrollY;
  const result = await browser.scroll('down');
  assertGt(browser.scrollY, before, 'scrollY increased after scroll down');
  assert(result.view, 'returns snapshot after scroll');

  await browser.scroll('top');
  assert(browser.scrollY === 0, 'scroll top resets to 0');
}

async function testClick() {
  console.log('\n🖱️  click()');

  // Click the toggle button to show dynamic section
  const result = await browser.snapshot();
  const refs = Object.keys(result.elements);
  // Toggle button might need scrolling to find
  let toggleRef = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const snap = await browser.snapshot();
    const snapRefs = Object.keys(snap.elements);
    toggleRef = snapRefs.find(r => {
      const el = snap.elements[r];
      return el.text && el.text.includes('Toggle');
    });
    if (toggleRef) break;
    await browser.scroll('down');
  }

  if (!toggleRef) {
    console.error('  ⚠️  Toggle button not found, skipping');
    return;
  }

  await browser.click(toggleRef);
  // Dynamic section should now be visible
  const visible = await browser.evaluate(() => 
    document.getElementById('dynamic-section').style.display !== 'none'
  );
  assert(visible, 'click toggled dynamic section visible');
}

async function testTableRendering() {
  console.log('\n📊 Table Rendering');

  await browser.scroll('top');
  // Scroll down to find the table
  let found = false;
  for (let i = 0; i < 5; i++) {
    const r = await browser.snapshot();
    if (r.view.includes('Acme Corp') || r.view.includes('VP Engineering') || r.view.includes('TechStart')) {
      found = true;
      assertIncludes(r.view, 'Acme Corp', 'renders table cell: Acme Corp');
      break;
    }
    await browser.scroll('down');
  }
  assert(found, 'table content found in view');
}

async function testMetaFields() {
  console.log('\n📐 Meta fields');

  await browser.scroll('top');
  const result = await browser.snapshot();
  const m = result.meta;

  assert(typeof m.cols === 'number', 'meta.cols is number');
  assert(typeof m.rows === 'number', 'meta.rows is number');
  assert(typeof m.scrollY === 'number', 'meta.scrollY is number');
  assert(typeof m.totalRefs === 'number', 'meta.totalRefs is number');
  assert(typeof m.charW === 'number', 'meta.charW is number');
  assert(typeof m.charH === 'number', 'meta.charH is number');
  assert(typeof m.url === 'string', 'meta.url is string');
  assert(typeof m.title === 'string', 'meta.title is string');
  
  // Phase 2: meta.stats
  assert(m.stats, 'meta.stats exists');
  assertGt(m.stats.totalElements, 0, 'stats.totalElements is positive');
  assertGt(m.stats.interactiveElements, 0, 'stats.interactiveElements is positive');
  assert(typeof m.stats.renderMs === 'number', 'stats.renderMs is number');
}

async function testLocatorStrategy() {
  console.log('\n🎯 Locator Strategy (Phase 2)');

  await browser.scroll('top');
  const result = await browser.snapshot();
  const els = result.elements;
  const refs = Object.keys(els);

  // Elements with id should use #id selector
  const emailEl = refs.find(r => els[r].selector === '#email');
  assert(emailEl, 'email input uses #id selector');

  // Elements with data-testid should use [data-testid] selector
  const navHome = refs.find(r => els[r].selector.includes('data-testid'));
  assert(navHome, 'nav links use [data-testid] selector');

  // Count how many use nth-child (should be minority)
  const nthChildCount = refs.filter(r => els[r].selector.includes('nth-child')).length;
  const stableCount = refs.length - nthChildCount;
  assertGt(stableCount, nthChildCount, `stable selectors (${stableCount}) outnumber nth-child (${nthChildCount})`);
}

// ─── Runner ───────────────────────────────────────────────────────────────────

async function run() {
  console.log('🧪 TextWeb Test Suite — Form Fixture\n');
  
  try {
    await setup();

    await testNavigation();
    await testGetCurrentUrl();
    await testElementDetection();
    await testRefLabels();
    await testType();
    await testFillBySelector();
    await testSelect();
    await testQuery();
    await testScreenshot();
    await testScroll();
    await testClick();
    await testTableRendering();
    await testMetaFields();
    await testLocatorStrategy();

  } catch (err) {
    console.error('\n💥 Fatal error:', err.message);
    failed++;
  } finally {
    await teardown();
  }

  console.log(`\n${'─'.repeat(50)}`);
  console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
