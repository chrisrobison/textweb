#!/usr/bin/env node
/**
 * TextWeb Test Suite — Diff-Based Incremental Snapshots
 *
 * Pure tests for the line diff, hunk context, ref bookkeeping, fallback rules
 * and stable refs; then real multi-step flows through AgentBrowser, the HTTP
 * API and the CLI REPL.
 */

const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { diffLines, buildHunks, computeDiff, createRefAllocator, refKey } = require('../src/diff');
const { AgentBrowser } = require('../src/browser');
const { formatSnapshotText } = require('../src/output');
const { createServer } = require('../src/server');

const fixture = (name) => `file://${path.join(__dirname, 'fixtures', name)}`;
const DIFF_APP = fixture('diff-app.html');
const FORM = fixture('form.html');
const CLI_PATH = path.join(__dirname, '..', 'src', 'cli.js');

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

function assertEq(actual, expected, name) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  assert(ok, ok ? name : `${name}\n       expected: ${JSON.stringify(expected)}\n       actual:   ${JSON.stringify(actual)}`);
}

const rows = (n, prefix = 'row') => Array.from({ length: n }, (_, i) => `${prefix} ${i}`);
const snap = (lines, extra = {}) => ({
  url: 'https://x.test/a', view: lines.join('\n'), elements: {}, legend: [], layoutKey: 'k', ...extra,
});

// ─── Unit: line diff + hunks ─────────────────────────────────────────────────

function testDiffLines() {
  console.log('\n[unit] diffLines edit script');
  const kinds = (ops) => ops.map((o) => o.type).join('');
  assertEq(kinds(diffLines(['a', 'b', 'c'], ['a', 'b', 'c'])), '===', 'identical → all "="');
  assertEq(kinds(diffLines(['a', 'b', 'c'], ['a', 'X', 'c'])), '=-+=', 'one replaced line → -+');
  assertEq(kinds(diffLines(['a', 'c'], ['a', 'b', 'c'])), '=+=', 'insertion → +');
  assertEq(kinds(diffLines(['a', 'b', 'c'], ['a', 'c'])), '=-=', 'deletion → -');
  assertEq(kinds(diffLines([], ['a', 'b'])), '++', 'empty → all added');
  assertEq(kinds(diffLines(['a', 'b'], [])), '--', 'all removed');
  const ops = diffLines(['1', '2', '3', '4', '5', '6'], ['1', '3', '4', 'X', '6']);
  assertEq(ops.filter((o) => o.type === '=').map((o) => o.prev), [0, 2, 3, 5], 'LCS keeps the right common lines');
  assert(diffLines(rows(3000, 'p'), rows(3000, 'q')) === null, 'too-large problems bail out (null) instead of hanging');
}

function testHunks() {
  console.log('\n[unit] unified hunks with 2 lines of context');
  const prev = rows(20);
  const mid = rows(20); mid[10] = 'row 10 CHANGED';
  const h = buildHunks(diffLines(prev, mid), prev, mid, 2);
  assertEq(h.length, 1, 'one change → one hunk');
  assertEq(h[0].lines, [' row 8', ' row 9', '-row 10', '+row 10 CHANGED', ' row 11', ' row 12'], 'exactly 2 context lines either side');
  assertEq(h[0].header, '@@ -9,5 +9,5 @@', 'hunk header uses 1-based unified-diff ranges');

  const first = rows(20); first[0] = 'FIRST';
  const hf = buildHunks(diffLines(prev, first), prev, first, 2);
  assertEq(hf[0].lines, ['-row 0', '+FIRST', ' row 1', ' row 2'], 'context is clipped at the top of the grid');

  const far = rows(30); far[3] = 'A'; far[25] = 'B';
  assertEq(buildHunks(diffLines(rows(30), far), rows(30), far, 2).length, 2, 'distant changes → two hunks');
  const near = rows(30); near[10] = 'A'; near[14] = 'B';
  assertEq(buildHunks(diffLines(rows(30), near), rows(30), near, 2).length, 1, 'changes within 2*context merge into one hunk');

  const ins = rows(20); ins.splice(10, 0, 'INSERTED');
  const hi = buildHunks(diffLines(prev, ins), prev, ins, 2);
  assert(hi[0].lines.filter((l) => l[0] === '+').length === 1 && hi[0].lines.filter((l) => l[0] === '-').length === 0, 'a pure insertion has only "+" lines');
}

// ─── Unit: computeDiff + fallbacks ───────────────────────────────────────────

function testComputeDiff() {
  console.log('\n[unit] computeDiff: localized change');
  const prev = snap(rows(20));
  const next = rows(20); next[10] = 'row 10 CHANGED';
  const d = computeDiff(prev, snap(next));
  assert(d.mode === 'diff', 'a one-line change is a diff');
  assert(d.stats.changedRows === 1 && d.stats.totalRows === 20, 'stats count changed vs total rows');
  assert(d.text.startsWith('=== DIFF vs previous snapshot: 1/20 rows changed ==='), 'header states the size of the change');
  assert(d.text.includes('-row 10') && d.text.includes('+row 10 CHANGED') && d.text.includes(' row 9'), 'changed lines and context are in the text');
  assert(!d.text.includes('row 0'), 'unchanged, far-away rows are NOT sent');

  const same = computeDiff(prev, snap(rows(20)));
  assert(same.mode === 'diff' && same.text.includes('(no grid changes)') && same.stats.changedRows === 0, 'identical grids → a tiny "(no grid changes)" diff');
}

function testFallbacks() {
  console.log('\n[unit] computeDiff: fallback to a full snapshot');
  const prev = snap(rows(20));
  const cur = rows(20); cur[5] = 'x';

  assertEq(computeDiff(null, snap(cur)), { mode: 'full', reason: 'no-previous-snapshot' }, 'no prior snapshot → full');
  assertEq(computeDiff(prev, snap(cur, { url: 'https://x.test/b' })).reason, 'url-changed', 'path changed → full');
  assertEq(computeDiff(prev, snap(cur, { url: 'https://y.test/a' })).reason, 'url-changed', 'origin changed → full');
  assertEq(computeDiff(prev, snap(cur, { url: 'https://x.test/a?page=2#top' })).mode, 'diff', 'query/hash changes alone stay diffable (SPAs)');
  assertEq(computeDiff(prev, snap(cur, { layoutKey: 'other' })).reason, 'layout-options-changed', 'layout options changed → full');

  const lots = rows(10); for (let i = 0; i < 5; i++) lots[i] = `changed ${i}`;
  const big = computeDiff(snap(rows(10)), snap(lots));
  assert(big.mode === 'full' && big.reason === 'too-many-changes', '50% of rows changed → full (threshold is 40%)');
  const some = rows(10); for (let i = 0; i < 3; i++) some[i] = `changed ${i}`;
  assertEq(computeDiff(snap(rows(10)), snap(some)).mode, 'diff', '30% of rows changed → still a diff');
  assertEq(computeDiff(snap(rows(10)), snap(some), { maxChangedRatio: 0.2 }).reason, 'too-many-changes', 'the threshold is configurable');

  const tiny = computeDiff(prev, snap(cur), { fullLength: 10 });
  assertEq(tiny.reason, 'diff-larger-than-full', 'a diff bigger than the full snapshot → full');
  const roomy = computeDiff(prev, snap(cur), { fullLength: 100000 });
  assertEq(roomy.mode, 'diff', 'a diff smaller than the full snapshot is kept');

  assertEq(computeDiff(snap(rows(3000, 'p')), snap(rows(3000, 'q'))).reason, 'too-large-to-diff', 'huge unrelated grids → full');
}

function testRefDiff() {
  console.log('\n[unit] computeDiff: added / removed / changed refs');
  const e = (selector, text = '') => ({ selector, semantic: 'link', text });
  const prev = snap(rows(20), {
    elements: { 0: e('#a'), 1: e('#b'), 2: e('#c') },
    legend: [{ ref: 0, kind: 'link' }, { ref: 1, kind: 'input' }, { ref: 2, kind: 'button' }],
  });
  const next = rows(20); next[4] = 'new row';
  const cur = snap(next, {
    elements: { 0: e('#a'), 1: e('#b'), 3: e('#d') },
    legend: [{ ref: 0, kind: 'link' }, { ref: 1, kind: 'input', value: 'x' }, { ref: 3, kind: 'button', text: 'Next' }],
  });
  const d = computeDiff(prev, cur);
  assertEq(d.addedRefs, [3], 'ref 3 is new');
  assertEq(d.removedRefs, [2], 'ref 2 is gone');
  assertEq(d.changedRefs, [1], 'ref 1 changed (its value)');
  assert(d.text.includes('+ref [3] button "Next"'), 'added refs are described with their legend entry');
  assert(/^-ref 2$/m.test(d.text), 'removed refs are listed by id');
  assert(d.text.includes('~ref [1] input value="x"'), 'changed refs show the new legend entry');
}

// ─── Unit: stable refs ───────────────────────────────────────────────────────

function testStableRefs() {
  console.log('\n[unit] stable ref allocation');
  const A = { semantic: 'link', selector: 'a-A', text: 'A' };
  const B = { semantic: 'link', selector: 'a-B', text: 'B' };
  const Q = { semantic: 'input', selector: '#q', text: '' };
  const prev = { 0: A, 1: B, 2: Q };

  const fresh = createRefAllocator(null);
  assertEq([fresh.assign('k1'), fresh.assign('k2'), fresh.assign('k3')], [0, 1, 2], 'no previous snapshot → sequential from 0');

  const alloc = createRefAllocator(prev);
  const X = { semantic: 'link', selector: 'a-X', text: 'X' };
  assertEq(alloc.assign(refKey(X)), 3, 'a new element gets a fresh number above the old maximum');
  assertEq(alloc.assign(refKey(A)), 0, 'A keeps ref 0 even though X now precedes it');
  assertEq(alloc.assign(refKey(B)), 1, 'B keeps ref 1');
  assertEq(alloc.assign(refKey({ ...Q, text: 'typed value' })), 2, 'an input keeps its ref when its value changes');
  assertEq(alloc.count(), 4, 'count tracks assignments');

  const alloc2 = createRefAllocator(prev); // B removed in the new render
  alloc2.assign(refKey(A));
  assertEq(alloc2.assign(refKey({ semantic: 'link', selector: 'a-C', text: 'C' })), 3, 'a removed ref number is not immediately recycled');

  const alloc3 = createRefAllocator({ 0: A, 1: { ...A } }); // two identical keys
  assertEq([alloc3.assign(refKey(A)), alloc3.assign(refKey(A))], [0, 1], 'duplicate keys map to distinct refs, in order');
}

// ─── Integration: AgentBrowser ───────────────────────────────────────────────

const refBySelector = (res, sel) => {
  const hit = Object.entries(res.elements).find(([, e]) => e.selector === sel);
  return hit ? Number(hit[0]) : null;
};

async function testBrowserFlow() {
  console.log('\n[browser] multi-step flow with diff:true');
  const b = new AgentBrowser({ cols: 120 });
  try {
    const r1 = await b.navigate(DIFF_APP, { diff: true });
    assert(r1.diff && r1.diff.mode === 'full' && r1.diff.reason === 'no-previous-snapshot', 'first snapshot is full');

    const add = refBySelector(r1, '#add');
    const remove = refBySelector(r1, '#remove');
    const name = refBySelector(r1, '#name');
    assert(add !== null && remove !== null && name !== null, 'found the add/remove/name controls');

    const r2 = await b.click(add, { diff: true });
    assert(r2.diff.mode === 'diff', 'adding an item is a diff, not a full snapshot');
    assert(r2.diff.addedRefs.length === 1 && r2.diff.removedRefs.length === 0, 'exactly one ref added, none removed');
    const item1 = r2.diff.addedRefs[0];
    assert(r2.elements[item1].text === 'Item 1', 'the added ref is "Item 1"');
    assert(refBySelector(r2, '#add') === add && refBySelector(r2, '#remove') === remove && refBySelector(r2, '#name') === name, 'existing refs did NOT renumber');
    assert(r2.diff.text.includes('Items: 1') && r2.diff.text.includes('Item 1'), 'the changed lines are in the diff');
    assert(r2.diff.text.includes(`+ref [${item1}] link "Item 1" href="#i1"`), 'the new ref is described in the diff');
    const fullLen = formatSnapshotText(r2, { diff: false }).length;
    assert(r2.diff.text.length < fullLen / 2, `the diff is far smaller than a full snapshot (${r2.diff.text.length} vs ${fullLen} chars)`);
    assert(r2.diff.text.includes('Static line 01'), 'the 2-line context after the change is included');
    assert(!r2.diff.text.includes('Static line 05') && !r2.diff.text.includes('Static line 20'), 'unchanged rows beyond the context are not re-sent');

    const r3 = await b.click(add, { diff: true });
    assertEq(r3.diff.addedRefs.length, 1, 'second add → one more ref');
    assert(r3.elements[item1] && r3.elements[item1].text === 'Item 1', 'Item 1 kept its ref number');
    const item2 = r3.diff.addedRefs[0];
    assert(item2 !== item1, 'and Item 2 got a different one');

    const r4 = await b.type(name, 'Ada', { diff: true });
    assert(r4.diff.mode === 'diff' && r4.diff.addedRefs.length === 0, 'typing changes lines, adds no refs');
    assert(r4.diff.text.includes('Ada'), 'the typed text shows up in the diff');
    assert(refBySelector(r4, '#name') === name, 'the input kept its ref across the value change');

    const r5 = await b.click(remove, { diff: true });
    assert(r5.diff.removedRefs.includes(item2), 'removing the last item reports its ref as removed');
    assert(new RegExp(`^-ref ${item2}$`, 'm').test(r5.diff.text), 'removed ref listed in the text');
    assert(!r5.elements[item2], 'and the ref is gone from the map');

    // diff:false behaves exactly as before.
    const plain = await b.snapshot();
    assert(plain.diff === undefined, 'no diff key unless requested');
    assertEq(Object.keys(plain.elements).map(Number).sort((x, y) => x - y), Object.keys(plain.elements).map((_, i) => i), 'without diff, refs are plain sequential 0..n-1');
    const quiet = await b.snapshot({ diff: true });
    assert(quiet.diff.mode === 'diff' && quiet.diff.text.includes('(no grid changes)'), 'an unchanged page diffs to "(no grid changes)"');

    // A same-page diff after a full one keeps refs aligned with the agent's view.
    const text = formatSnapshotText(quiet, { diff: true });
    assertEq(text, quiet.diff.text, 'formatSnapshotText returns the diff text in diff mode');

    // Fallbacks in a live session.
    const away = await b.navigate(FORM, { diff: true });
    assert(away.diff.mode === 'full' && away.diff.reason === 'url-changed', 'navigating to another page → full snapshot');
    assert(Object.keys(away.elements)[0] === '0', 'refs restart from 0 on a new page');
    const fullText = formatSnapshotText(away, { diff: true });
    assert(fullText.startsWith('[full snapshot: url-changed]'), 'the full snapshot says why it is full');

    await b.navigate(DIFF_APP);
    await b.snapshot();
    await b.page.evaluate(() => { for (let i = 0; i < 25; i++) document.getElementById('add').click(); });
    const flood = await b.snapshot({ diff: true });
    assert(flood.diff.mode === 'full' && flood.diff.reason === 'too-many-changes', '25 new rows → too many changes → full snapshot');

    const scrolled = await b.scroll('down', 1, { diff: true });
    assert(scrolled.diff.mode === 'full' && scrolled.diff.reason === 'layout-options-changed', 'scrolling the viewport → full snapshot');

    const toggled = await b.snapshot({ diff: true, compactGrid: false });
    assert(toggled.diff.mode === 'full' && toggled.diff.reason === 'layout-options-changed', 'switching compactGrid mid-session → full snapshot');
  } finally {
    await b.close();
  }
}

// ─── Integration: HTTP ───────────────────────────────────────────────────────

function request(port, method, pathname, payload) {
  return new Promise((resolve, reject) => {
    const body = payload ? JSON.stringify(payload) : null;
    const req = http.request({
      hostname: '127.0.0.1', port, path: pathname, method,
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function testHttpDiff() {
  console.log('\n[http] diff:true over the REST API');
  const server = createServer({ allowFileUrls: true }); // fixtures are file:// URLs
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  try {
    const nav = await request(port, 'POST', '/navigate', { url: DIFF_APP, diff: true });
    assert(nav.body.diff && nav.body.diff.mode === 'full', 'navigate → full, with a diff descriptor');
    assert(typeof nav.body.view === 'string', 'a full snapshot still carries the view');
    const add = Number(Object.entries(nav.body.elements).find(([, e]) => e.selector === '#add')[0]);

    const click = await request(port, 'POST', '/click', { ref: add, diff: true });
    assert(click.body.diff.mode === 'diff', 'click → diff');
    assert(click.body.view === undefined, 'the full view is omitted when a diff is sent');
    assert(click.body.diff.addedRefs.length === 1, 'addedRefs reported');
    assert(Object.keys(click.body.elements).length === 1, 'only the added element is returned in `elements`');
    assert(click.body.diff.text.includes('Item 1'), 'diff text reaches the client');

    const noDiff = await request(port, 'POST', '/click', { ref: add });
    assert(typeof noDiff.body.view === 'string' && noDiff.body.diff === undefined, 'without diff the response is the legacy full shape');

    const viaOptions = await request(port, 'POST', '/click', { ref: add, options: { diff: true } });
    assert(viaOptions.body.diff && viaOptions.body.diff.mode === 'diff', 'diff inside body.options works too');

    const get = await request(port, 'GET', '/snapshot?diff=true');
    assert(get.body.diff && get.body.diff.mode === 'diff' && get.body.diff.text.includes('(no grid changes)'), 'GET /snapshot?diff=true → "(no grid changes)"');
  } finally {
    await request(port, 'POST', '/close', {});
    await new Promise((r) => server.close(r));
  }
}

// ─── Integration: CLI REPL ───────────────────────────────────────────────────

function runRepl(args, commands) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [CLI_PATH, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let sent = 0;
    const timer = setTimeout(() => { child.kill(); reject(new Error('REPL timeout')); }, 120000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      out += chunk;
      // Send the next command each time a fresh prompt appears.
      const prompts = (out.match(/textweb> /g) || []).length;
      while (sent < commands.length && prompts > sent) {
        child.stdin.write(`${commands[sent++]}\n`);
      }
    });
    child.on('close', () => { clearTimeout(timer); resolve(out); });
  });
}

async function testRepl() {
  console.log('\n[cli] --interactive --diff');
  const out = await runRepl(['--interactive', '--diff', DIFF_APP], ['click 0', 'snapshot', 'quit']);
  assert(out.includes('Item 1'), 'the REPL parses "click 0" and the page reacts (the whitespace-split bug is fixed)');
  assert(out.includes('=== DIFF vs previous snapshot'), 'after an action, --diff prints a diff');
  assert(out.includes('(no grid changes)'), 'a follow-up snapshot reports "(no grid changes)"');
  assert(out.includes('Goodbye!'), 'quit exits cleanly');
  assert(!out.includes('\\n'), 'no literal "\\n" sequences leak into the output');
}

async function run() {
  console.log('TextWeb Test Suite - Diff Snapshots');

  testDiffLines();
  testHunks();
  testComputeDiff();
  testFallbacks();
  testRefDiff();
  testStableRefs();
  await testBrowserFlow();
  await testHttpDiff();
  await testRepl();

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
