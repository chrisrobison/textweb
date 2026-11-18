#!/usr/bin/env node
/**
 * TextWeb Test Suite — Interactive Overlay & Modal Isolation
 *
 * Unit tests for ⟨…⟩ occluded rendering and background suppression, then real
 * renders of a <dialog>.showModal(), a div-built overlay and a cookie banner.
 */

const path = require('path');
const { AgentBrowser } = require('../src/browser');
const { renderGrid, renderWithModal, formatElement } = require('../src/renderer');

const fixture = (name) => `file://${path.join(__dirname, 'fixtures', name)}`;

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

// ─── Unit: synthetic elements ────────────────────────────────────────────────

const CHAR_W = 10;
const CHAR_H = 16;

function el(o) {
  return {
    text: '', label: '', tag: 'span', semantic: 'text', headingLevel: 0, interactive: false,
    x: 0, y: 0, w: 60, h: 16, z: 0, href: null, selector: 's', domPath: `p/${o.text}`,
    inModal: false, occluded: false,
    ...o,
  };
}
const button = (text, x, y, extra) => el({ text, tag: 'button', semantic: 'button', interactive: true, selector: `#${text}`, x, y, ...extra });
const link = (text, x, y, extra) => el({ text, tag: 'a', semantic: 'link', interactive: true, href: `https://e.test/${text}`, selector: `a-${text}`, x, y, ...extra });

function testOccludedRendering() {
  console.log('\n[unit] occluded interactive elements render without a ref');
  assert(formatElement(button('Go', 0, 0), null, 120, 0, CHAR_W) === '⟨Go⟩', 'button → ⟨Go⟩');
  assert(formatElement(button('Go', 0, 0), 3, 120, 0, CHAR_W) === '[3 Go]', 'with a ref it is the normal [3 Go]');
  assert(formatElement(link('Docs', 0, 0), null, 120, 0, CHAR_W) === 'Docs', 'link → plain text');
  assert(formatElement(el({ semantic: 'input', interactive: true, text: 'name', tag: 'input' }), null, 120, 0, CHAR_W) === '⟨name⟩', 'input → ⟨value⟩');
  assert(formatElement(el({ semantic: 'checkbox', interactive: true, checked: true, text: 'x', tag: 'input' }), null, 120, 0, CHAR_W) === '⟨X⟩ x', 'checkbox → ⟨X⟩');
  assert(formatElement(el({ text: 'plain', semantic: 'text' }), null, 120, 0, CHAR_W) === 'plain', 'static text is untouched');

  const { view, elements, meta } = renderGrid(
    [button('Hidden', 0, 0, { occluded: true }), button('Visible', 200, 0)],
    120, CHAR_W, CHAR_H, 0, {}
  );
  assert(Object.keys(elements).length === 1 && elements[0].text === 'Visible', 'only the visible button gets a ref (and it is [0])');
  assert(view.includes('⟨Hidden⟩') && view.includes('[0 Visible]'), 'both are drawn, only one is clickable');
  assert(meta.occludedRefs === 1, 'meta.occludedRefs counts the suppressed ref');
}

function testRenderWithModalUnit() {
  console.log('\n[unit] renderWithModal isolates the modal and kills background refs');
  const elements = [
    link('BackgroundLink', 0, 0),
    button('BackgroundBtn', 0, 40),
    el({ text: 'Plain background text', x: 0, y: 80, w: 200 }),
    el({ text: 'Dialog title', tag: 'h2', semantic: 'heading', headingLevel: 2, x: 300, y: 300, w: 120, inModal: true }),
    button('Confirm', 300, 340, { inModal: true }),
    button('Dismiss', 400, 340, { inModal: true }),
  ];
  const modal = { kind: 'strong', role: 'dialog', label: 'Sure?' };
  const out = renderWithModal(elements, modal, 120, CHAR_W, CHAR_H, 0, { includeLayout: true }, 5, false);

  const lines = out.view.split('\n');
  assert(lines[0] === '=== ACTIVE MODAL "Sure?" [refs=0-1] ===', 'labelled boundary on the first line');
  const end = lines.indexOf('=== END MODAL ===');
  const bg = lines.findIndex((l) => l.startsWith('=== BACKGROUND'));
  assert(end > 0 && bg > end, 'modal block, then END, then background');
  assert(lines.slice(1, end).join('\n').includes('[0 Confirm]') && lines.slice(1, end).join('\n').includes('[1 Dismiss]'), 'modal buttons are [0] and [1]');
  const background = lines.slice(bg).join('\n');
  assert(!/\[\d+/.test(background), 'no [ref] markers anywhere in the background');
  assert(background.includes('BackgroundLink') && background.includes('⟨BackgroundBtn⟩'), 'background content is still visible, just inert');
  assert(Object.keys(out.elements).length === 2, 'the ref map holds only the modal refs');
  assert(out.meta.modal.suppressedRefs === 2 && out.meta.modal.backgroundElements === 3, 'meta.modal reports what was suppressed');
  assert(out.layout.every((e) => e.row >= 1 && lines[e.row] !== undefined), 'layout rows account for the banner line');

  const hidden = renderWithModal(elements, modal, 120, CHAR_W, CHAR_H, 0, {}, 5, true);
  assert(/=== BACKGROUND hidden \(\d+ lines/.test(hidden.view) && !hidden.view.includes('BackgroundLink'), 'hideBackground omits the background entirely');

  const many = [...elements];
  for (let i = 0; i < 12; i++) many.push(el({ text: `filler ${i}`, x: 0, y: 120 + i * 20, w: 80 }));
  const capped = renderWithModal(many, modal, 120, CHAR_W, CHAR_H, 0, {}, 5, false);
  assert(/… \d+ more background lines hidden/.test(capped.view), 'a long background is summarised, not dumped');
}

// ─── Integration: <dialog>.showModal() ───────────────────────────────────────

async function testDialog() {
  console.log('\n[browser] <dialog> opened with showModal()');
  const b = new AgentBrowser({ cols: 120 });
  try {
    const r = await b.navigate(fixture('modal.html'));
    const lines = r.view.split('\n');

    assert(lines[0] === '=== ACTIVE MODAL "Confirm delete" [refs=0-1] ===', 'the modal is rendered first, labelled by its aria-label');
    assert(r.view.includes('=== END MODAL ==='), 'the modal is closed off by an END marker');
    const bgAt = r.view.indexOf('=== BACKGROUND');
    assert(bgAt > r.view.indexOf('=== END MODAL ==='), 'the background follows the modal');

    const modalPart = r.view.slice(0, bgAt);
    const bgPart = r.view.slice(bgAt);
    assert(/\[0 Cancel\]/.test(modalPart) && /\[1 Delete\]/.test(modalPart), 'modal buttons are [0] Cancel and [1] Delete');
    assert(bgPart.includes('Background link A') && bgPart.includes('Main page'.toUpperCase()), 'background text is still shown');
    assert(!/\[\d+/.test(bgPart), 'no [ref] markers on any background element');
    assert(Object.keys(r.elements).length === 2, 'only the modal exposes refs');
    assert(r.meta.modal && r.meta.modal.kind === 'strong' && r.meta.modal.suppressedRefs === 3, 'meta.modal: kind and 3 suppressed background refs');
    assert(r.legend.length === 2 && r.legend.every((e) => e.kind === 'button'), 'the legend only describes the modal refs');

    // A background element really cannot be reached by ref.
    let threw = false;
    try { await b.click(5); } catch (e) { threw = /not found/.test(e.message); }
    assert(threw, 'clicking a background ref is impossible (ref [5] does not exist)');

    // Interacting with the modal restores the page.
    const after = await b.click(0); // Cancel → dialog.close()
    assert(!after.view.includes('ACTIVE MODAL'), 'after Cancel the modal is gone');
    assert(after.meta.modal === undefined, 'meta.modal is cleared');
    assert(/\[0\]Background link A/.test(after.view) && /\[1\]Background link B/.test(after.view), 'background refs return once the modal closes');
  } finally {
    await b.close();
  }
}

async function testIsolationOptOut() {
  console.log('\n[browser] isolateModals:false renders the flat page');
  const off = new AgentBrowser({ cols: 120, isolateModals: false });
  const on = new AgentBrowser({ cols: 120 });
  try {
    const flat = await off.navigate(fixture('modal.html'));
    assert(!flat.view.includes('ACTIVE MODAL') && !flat.view.includes('BACKGROUND'), 'no modal boundaries');
    assert(Object.keys(flat.elements).length === 5, 'every element keeps its ref (2 links, 1 input, 2 buttons)');
    assert(flat.meta.occludedRefs === 0, 'nothing is suppressed');

    const iso = await on.navigate(fixture('modal.html'));
    assert(iso.view.includes('ACTIVE MODAL'), 'default session isolates');
    const override = await on.snapshot({ isolateModals: false });
    assert(!override.view.includes('ACTIVE MODAL') && Object.keys(override.elements).length === 5, 'snapshot({isolateModals:false}) overrides the default per call');
    const restored = await on.snapshot();
    assert(restored.view.includes('ACTIVE MODAL'), 'the session default is unchanged afterwards');
  } finally {
    await off.close();
    await on.close();
  }
}

// ─── Integration: heuristics ─────────────────────────────────────────────────

async function testCustomOverlay() {
  console.log('\n[browser] a div-built overlay (no dialog semantics) is detected heuristically');
  const b = new AgentBrowser({ cols: 120 });
  try {
    const r = await b.navigate(fixture('custom-modal.html'));
    assert(r.meta.modal && r.meta.modal.kind === 'heuristic', 'detected as a heuristic modal');
    assert(r.view.startsWith('=== ACTIVE MODAL "Subscribe to our newsletter" [refs=0] ==='), 'labelled from the overlay heading');
    assert(Object.keys(r.elements).length === 1 && r.elements[0].text === 'No thanks', 'only "No thanks" is clickable');
    const bgPart = r.view.slice(r.view.indexOf('=== BACKGROUND'));
    assert(bgPart.includes('Link under the overlay') && !/\[\d+/.test(bgPart), 'the link under the overlay is visible but has no ref');
  } finally {
    await b.close();
  }
}

async function testCookieBanner() {
  console.log('\n[browser] a cookie banner is not a modal, but occludes what is under it');
  const b = new AgentBrowser({ cols: 120 });
  const legacy = new AgentBrowser({ cols: 120, isolateModals: false });
  try {
    const r = await b.navigate(fixture('cookie-banner.html'));
    assert(!r.view.includes('ACTIVE MODAL') && !r.meta.modal, 'a small fixed banner is not isolated as a modal');
    assert(/\[0\]Visible link/.test(r.view), 'the uncovered link keeps its ref');
    assert(/^Covered link$/m.test(r.view) && !/\[\d+\]Covered link/.test(r.view), 'the link under the banner loses its ref');
    const texts = Object.values(r.elements).map((e) => e.text);
    assert(texts.includes('Accept') && texts.includes('Reject') && !texts.includes('Covered link'), 'banner buttons are clickable, the covered link is not');
    assert(r.meta.occludedRefs === 1, 'exactly one ref was suppressed');

    const flat = await legacy.navigate(fixture('cookie-banner.html'));
    assert(/\[\d+\]Covered link/.test(flat.view) && flat.meta.occludedRefs === 0, 'with isolateModals:false the covered link keeps its ref (legacy)');
  } finally {
    await b.close();
    await legacy.close();
  }
}

async function testNoFalsePositives() {
  console.log('\n[browser] ordinary pages are unaffected');
  const b = new AgentBrowser({ cols: 120 });
  try {
    const form = await b.navigate(fixture('form.html'));
    assert(!form.meta.modal && form.meta.occludedRefs === 0, 'the form fixture has no modal and no occluded refs');
    assert(Object.keys(form.elements).length === 33, 'all 33 interactive elements keep refs');
    const cols = await b.navigate(fixture('multicolumn.html'));
    assert(!cols.meta.modal && cols.meta.occludedRefs === 0, 'the multicolumn fixture is unaffected too');
  } finally {
    await b.close();
  }
}

async function run() {
  console.log('TextWeb Test Suite - Modal Isolation');

  testOccludedRendering();
  testRenderWithModalUnit();
  await testDialog();
  await testIsolationOptOut();
  await testCustomOverlay();
  await testCookieBanner();
  await testNoFalsePositives();

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
