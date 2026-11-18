#!/usr/bin/env node
/**
 * TextWeb Test Suite — Hybrid (compact-hybrid) output and ref legend
 *
 * Unit tests for legend formatting + the redundancy rules, then the default
 * output of the CLI, MCP server and HTTP API.
 */

const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { buildLegendEntry, formatLegendEntry, formatLegend, relativizeHref } = require('../src/legend');
const { formatSnapshotText, normalizeOutputMode, LEGEND_HEADER, DEFAULT_OUTPUT_MODE } = require('../src/output');
const { createServer } = require('../src/server');

const CLI_PATH = path.join(__dirname, '..', 'src', 'cli.js');
const MCP_PATH = path.join(__dirname, '..', 'mcp', 'index.js');
const FORM_URL = `file://${path.join(__dirname, 'fixtures', 'form.html')}`;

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
  const ok = actual === expected;
  assert(ok, ok ? name : `${name}\n       expected: ${JSON.stringify(expected)}\n       actual:   ${JSON.stringify(actual)}`);
}

// A ref-map entry as renderGrid produces it, with sensible blanks.
const el = (o) => ({
  semantic: 'text', tag: 'div', text: '', label: '', role: null, ariaLabel: '', inputType: '',
  placeholder: null, value: null, checked: false, disabled: false, required: false, href: null,
  ...o,
});

const PAGE = 'https://example.com/';
const line = (ref, e, cell, ctx = { pageUrl: PAGE, viewText: '' }) =>
  formatLegendEntry(buildLegendEntry({ ref, el: e, cell }, ctx));

// ─── Unit: legend lines ──────────────────────────────────────────────────────

function testSpecExamples() {
  console.log('\n[legend] the documented examples');
  assertEq(
    line(12, el({ semantic: 'button', tag: 'button', text: 'Submit' }), '[12 Submit]'),
    '[12] button',
    'button whose text is fully visible is just "[12] button"'
  );
  assertEq(
    line(13, el({ semantic: 'link', tag: 'a', text: 'Pricing', href: 'https://example.com/pricing' }), '[13]Pricing'),
    '[13] link "Pricing" href="/pricing"',
    'link repeats its text because it carries an href'
  );
  assertEq(
    line(
      14,
      el({ semantic: 'input', tag: 'input', inputType: 'email', placeholder: 'you@example.com', label: 'Email', text: 'you@example.com', value: '' }),
      '[14:you@example.com]',
      { pageUrl: PAGE, viewText: 'Email\n[14:you@example.com]' }
    ),
    '[14] input[email] placeholder="you@example.com"',
    'email input: type, placeholder; label omitted because it is visible in the grid'
  );
}

function testRedundancyRules() {
  console.log('\n[legend] redundancy rules');
  assertEq(
    line(5, el({ semantic: 'button', tag: 'button', text: 'Save', disabled: true }), '[5 Save]'),
    '[5] button "Save" disabled',
    'disabled → text is repeated'
  );
  assertEq(
    line(9, el({ semantic: 'checkbox', tag: 'input', checked: true, text: 'on' }), '[9:X] on'),
    '[9] checkbox checked',
    'checked checkbox: state shown'
  );
  assertEq(
    line(9, el({ semantic: 'checkbox', tag: 'input', checked: false, text: 'on' }), '[9: ] on'),
    '[9] checkbox',
    'unchecked checkbox adds nothing'
  );
  assertEq(
    line(6, el({ semantic: 'input', tag: 'input', inputType: 'text', value: 'abc', text: 'abc' }), '[6:abc]'),
    '[6] input value="abc"',
    'a filled input reports its value; plain type="text" is not spelled out'
  );
  assertEq(
    line(3, el({ semantic: 'button', tag: 'button', text: '', ariaLabel: 'Close' }), '[3 ]'),
    '[3] button aria-label="Close"',
    'icon button: aria-label is the only name'
  );
  assertEq(
    line(3, el({ semantic: 'button', tag: 'button', text: 'Close', ariaLabel: 'Close' }), '[3 Close]'),
    '[3] button',
    'aria-label identical to visible text is omitted'
  );
  assertEq(
    line(4, el({ semantic: 'text', tag: 'div', role: 'tab', text: 'Overview' }), '[4]Overview'),
    '[4] tab',
    'role is the kind for a non-native widget (and not repeated)'
  );
  assertEq(
    line(4, el({ semantic: 'button', tag: 'div', role: 'switch', text: 'Dark mode' }), '[4 Dark mode]'),
    '[4] button role=switch',
    'a role that differs from the kind is shown'
  );
  assertEq(
    line(7, el({ semantic: 'button', tag: 'button', text: 'Pricing plans for teams' }), '[7 Pricing pl…]'),
    '[7] button "Pricing plans for teams"',
    'text that is NOT verbatim in the cell is shown in full'
  );
  assertEq(
    line(8, el({ semantic: 'input', tag: 'input', inputType: 'email', label: 'work email', required: true }), '[8:_____]', { pageUrl: PAGE, viewText: 'Name' }),
    '[8] input[email] label="work email" required',
    'a hidden label is shown; required is flagged'
  );
  assertEq(
    line(10, el({ semantic: 'select', tag: 'select', value: 'us', text: 'United States' }), '[10:▼ United States]'),
    '[10] select value="us"',
    'select reports its value'
  );
}

function testHrefs() {
  console.log('\n[legend] href shortening');
  assertEq(relativizeHref('https://example.com/a/b?x=1#h', PAGE), '/a/b?x=1#h', 'same-origin → path + query + hash');
  assertEq(relativizeHref('https://example.com/#about', PAGE), '#about', 'same page + hash → just the hash');
  assertEq(relativizeHref('https://other.test/x', PAGE), 'https://other.test/x', 'cross-origin stays absolute');
  assertEq(relativizeHref('javascript:void(0)', PAGE), null, 'javascript: hrefs are dropped');
  assertEq(relativizeHref('file:///tmp/a.html', 'file:///tmp/b.html'), 'file:///tmp/a.html', 'other file: pages (opaque origin) stay absolute');
  assertEq(relativizeHref('file:///tmp/a.html#sec', 'file:///tmp/a.html'), '#sec', 'a same-document anchor on a file: page is just the fragment');
  assertEq(relativizeHref('https://example.com/x', PAGE + 'x'), '/x', 'a same-origin link with no hash is its path');

  const longHref = `https://example.com/${'x'.repeat(300)}`;
  const l = line(1, el({ semantic: 'link', tag: 'a', text: 'Long', href: longHref }), '[1]Long');
  assert(l.length < 200 && l.includes('…'), 'very long hrefs are clipped');

  const q = line(1, el({ semantic: 'link', tag: 'a', text: 'Say "hi"', href: 'https://example.com/q' }), '[1]Say "hi"');
  assert(q.includes('"Say \\"hi\\""'), 'quotes inside values are escaped');
}

function testFormatLegend() {
  console.log('\n[legend] whole-legend formatting');
  const entries = [
    buildLegendEntry({ ref: 2, el: el({ semantic: 'button', tag: 'button', text: 'B' }), cell: '[2 B]' }, {}),
    buildLegendEntry({ ref: 1, el: el({ semantic: 'link', tag: 'a', text: 'A', href: 'https://x.test/' }), cell: '[1]A' }, {}),
  ];
  const sortedViaBuild = require('../src/legend').buildLegend(
    [{ ref: 2, el: el({ semantic: 'button', tag: 'button', text: 'B' }), cell: '[2 B]' },
     { ref: 1, el: el({ semantic: 'link', tag: 'a', text: 'A', href: 'https://x.test/' }), cell: '[1]A' }], {});
  assertEq(sortedViaBuild.map((e) => e.ref).join(','), '1,2', 'buildLegend orders entries by ref');
  assertEq(formatLegend(entries).split('\n').length, 2, 'one line per ref');
  assertEq(formatLegend([]), '', 'no refs → empty legend');
  assertEq(normalizeOutputMode('compact'), 'compact-hybrid', '"compact" is an alias for compact-hybrid');
  assertEq(normalizeOutputMode('bogus'), null, 'unknown modes are rejected');
  assertEq(DEFAULT_OUTPUT_MODE, 'compact-hybrid', 'compact-hybrid is the default mode');
}

// ─── Integration: CLI ────────────────────────────────────────────────────────

function runCli(args) {
  return spawnSync('node', [CLI_PATH, ...args], { encoding: 'utf8', timeout: 120000 });
}

function testCliDefault() {
  console.log('\n[cli] default output is compact-hybrid');
  const base = runCli([FORM_URL]);
  const explicit = runCli(['--output', 'compact-hybrid', FORM_URL]);
  const alias = runCli(['--output', 'compact', FORM_URL]);
  const grid = runCli(['--output', 'grid', FORM_URL]);

  assert(base.status === 0, 'default render exits 0');
  assertEq(base.stdout, explicit.stdout, 'no --output == --output compact-hybrid');
  assertEq(base.stdout, alias.stdout, '--output compact is the same mode');
  assert(base.stdout.includes(`\n${LEGEND_HEADER}\n`), 'default output contains the legend header');
  assert(/^\[6\] input\[email\] placeholder="john@example\.com" required$/m.test(base.stdout), 'email field legend line');
  assert(/^\[32\] link "View on GitHub" href="https:\/\/github\.com\/chrisrobison\/textweb"$/m.test(base.stdout), 'link legend line with absolute href');
  assert(/^\[28\] button$/m.test(base.stdout), 'plain button is just "[28] button"');
  assert(base.stdout.indexOf('PERSONAL INFORMATION') < base.stdout.indexOf(LEGEND_HEADER), 'grid comes first, legend below');

  assert(!grid.stdout.includes(LEGEND_HEADER), '--output grid has no legend');
  assert(grid.stdout.length < base.stdout.length, '--output grid is the bare grid');

  const gridView = grid.stdout.trimEnd();
  assert(base.stdout.startsWith(gridView), 'the legend is appended to exactly the same grid');

  const strict = runCli(['--no-compact-grid', FORM_URL]);
  assert(strict.status === 0 && strict.stdout.length > base.stdout.length, '--no-compact-grid renders the strict layout');
  const gutter = runCli(['--gutter', '8', FORM_URL]);
  assert(gutter.status === 0, '--gutter <n> is accepted');
  const bad = runCli(['--output', 'nope', FORM_URL]);
  assert(bad.status === 1 && /Invalid --output/.test(bad.stderr), 'an invalid --output is rejected');
}

// ─── Integration: MCP ────────────────────────────────────────────────────────

function mcpSession() {
  const child = spawn('node', [MCP_PATH], { stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  let buf = '';
  let nextId = 1;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const l of lines) {
      if (!l.trim()) continue;
      const msg = JSON.parse(l);
      const resolve = waiting.get(msg.id);
      if (resolve) { waiting.delete(msg.id); resolve(msg); }
    }
  });
  return {
    call(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`MCP timeout: ${method}`)), 90000);
        waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    close() { child.stdin.end(); },
  };
}

async function testMcp() {
  console.log('\n[mcp] default response is compact-hybrid');
  const s = mcpSession();
  const call = (name, args) => s.call('tools/call', { name, arguments: args });
  try {
    await s.call('initialize', {});
    const list = await s.call('tools/list', {});
    const nav = list.result.tools.find((t) => t.name === 'textweb_navigate');
    for (const prop of ['output', 'compact_grid', 'isolate_modals', 'diff']) {
      assert(nav.inputSchema.properties[prop], `textweb_navigate schema advertises "${prop}"`);
    }

    const def = (await call('textweb_navigate', { url: FORM_URL, session_id: 'legend' })).result.content[0].text;
    assert(def.startsWith('URL: '), 'response keeps the URL/Title/Refs header');
    assert(def.includes(`\n${LEGEND_HEADER}\n`), 'default MCP response has the legend');
    assert(/^\[6\] input\[email\] placeholder="john@example\.com" required$/m.test(def), 'MCP legend line for the email field');
    assert(!def.includes('Interactive elements:'), 'the old verbose element list is gone from the default');

    const legacy = (await call('textweb_navigate', { url: FORM_URL, session_id: 'legend', output: 'grid' })).result.content[0].text;
    assert(legacy.includes('Interactive elements:') && !legacy.includes(LEGEND_HEADER), 'output:"grid" keeps the legacy response');

    const strict = (await call('textweb_navigate', { url: FORM_URL, session_id: 'legend', compact_grid: false })).result.content[0].text;
    assert(strict.length > def.length, 'compact_grid:false returns the strict layout');
  } finally {
    s.close();
  }
}

// ─── Integration: HTTP ───────────────────────────────────────────────────────

function postJSON(port, pathname, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload || {});
    const req = http.request({
      hostname: '127.0.0.1', port, path: pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function testHttp() {
  console.log('\n[http] responses stay backward compatible and gain `legend`');
  const server = createServer({ allowFileUrls: true }); // fixtures are file:// URLs
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  try {
    const nav = await postJSON(port, '/navigate', { url: FORM_URL });
    assert(nav.status === 200 && nav.body.success === true, 'navigate succeeds');
    assert(typeof nav.body.view === 'string' && nav.body.view.length > 0, 'view is still the bare grid');
    assert(!nav.body.view.includes(LEGEND_HEADER), 'view does not contain the legend (legacy shape intact)');
    assert(nav.body.elements && nav.body.elements['6'], 'elements map is intact');
    assert(typeof nav.body.legend === 'string' && /^\[6\] input\[email\]/m.test(nav.body.legend), 'new `legend` text field');
    assert(nav.body.meta.compactGrid === true, 'meta.compactGrid is reported');

    const strict = await postJSON(port, '/navigate', { url: FORM_URL, compactGrid: false });
    assert(strict.body.meta.compactGrid === false, 'compactGrid:false in the body is honoured');
    assert(strict.body.view.length > nav.body.view.length, 'strict view is larger');

    const viaOptions = await postJSON(port, '/navigate', { url: FORM_URL, options: { compactGrid: false } });
    assert(viaOptions.body.meta.compactGrid === false, 'compactGrid inside body.options is honoured too');
  } finally {
    await postJSON(port, '/close', {});
    await new Promise((r) => server.close(r));
  }
}

async function run() {
  console.log('TextWeb Test Suite - Hybrid Output & Legend');

  testSpecExamples();
  testRedundancyRules();
  testHrefs();
  testFormatLegend();
  testCliDefault();
  await testMcp();
  await testHttp();

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
