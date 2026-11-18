#!/usr/bin/env node
/**
 * TextWeb Test Suite — HTTP server hardening and first-run behaviour
 *
 * Covers: loopback bind + Host check (DNS rebinding), Origin/CORS (CSRF),
 * bearer token, http(s)-only navigation, upload directory confinement
 * (including symlink escape), request body limit, opt-in Chromium sandbox
 * flag, and the MCP server's lazy, non-fatal handling of a missing Chromium.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createServer, DEFAULT_HOST } = require('../src/server');
const { AgentBrowser } = require('../src/browser');
const { parseArgs } = require('../src/cli');
const { findPlaywrightCli } = require('../src/ensure-browser');
const pkg = require('../package.json');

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

function request(port, { method = 'GET', pathname = '/health', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, json, raw: data });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

const post = (port, pathname, body, headers = {}) =>
  request(port, { method: 'POST', pathname, body, headers: { 'Content-Type': 'application/json', ...headers } });

function listen(server, host = DEFAULT_HOST) {
  return new Promise((resolve) => server.listen(0, host, () => resolve(server.address().port)));
}

const closeServer = (server) => new Promise((resolve) => server.close(resolve));

// ─── Defaults ────────────────────────────────────────────────────────────────

function testDefaults() {
  console.log('\n🔒 Secure defaults');
  assert(DEFAULT_HOST === '127.0.0.1', 'server default host is loopback');
  const saved = process.argv;
  process.argv = ['node', 'textweb', '--serve'];
  const opts = parseArgs();
  assert(opts.host === '127.0.0.1', 'CLI --serve defaults to 127.0.0.1');
  assert(opts.allowFileUrls === false, 'CLI: file:// URLs off by default');
  assert(opts.uploadDir === null, 'CLI: uploads off by default');
  assert(opts.corsOrigin.length === 0, 'CLI: no CORS origins by default');

  process.argv = ['node', 'textweb', '--serve', '--host', '0.0.0.0', '--cors-origin', 'https://a.test',
    '--cors-origin', 'https://b.test', '--token', 's3', '--allow-file-urls', '--upload-dir', '/tmp/x'];
  const o2 = parseArgs();
  process.argv = saved;
  assert(o2.host === '0.0.0.0' && o2.token === 's3' && o2.allowFileUrls && o2.uploadDir === '/tmp/x', 'CLI parses server flags');
  assert(o2.corsOrigin.length === 2, 'CLI --cors-origin is repeatable');
}

// ─── Gate: Host, Origin, token (no browser needed) ───────────────────────────

async function testGate() {
  console.log('\n🛡️  Request gate');
  const server = createServer({});
  const port = await listen(server);

  let r = await request(port);
  assert(r.status === 200 && r.json.status === 'ok', 'plain loopback request is served');
  assert(!r.headers['access-control-allow-origin'], 'no CORS header by default (no wildcard)');

  r = await request(port, { headers: { Host: 'evil.example.com' } });
  assert(r.status === 403, 'foreign Host header is refused (DNS rebinding)');

  r = await request(port, { headers: { Host: `localhost:${port}` } });
  assert(r.status === 200, 'localhost Host header is accepted');

  r = await request(port, { headers: { Origin: 'https://evil.example.com' } });
  assert(r.status === 403, 'cross-origin request is refused');
  r = await post(port, '/close', {}, { Origin: 'https://evil.example.com' });
  assert(r.status === 403, 'cross-origin POST is refused (CSRF)');

  r = await request(port, { method: 'OPTIONS', pathname: '/navigate', headers: { Origin: 'https://evil.example.com' } });
  assert(r.status === 403, 'preflight from an unlisted origin is refused');

  await closeServer(server);

  // Allowed origin
  const s2 = createServer({ corsOrigin: 'https://app.example.com' });
  const p2 = await listen(s2);
  r = await request(p2, { headers: { Origin: 'https://app.example.com' } });
  assert(r.status === 200 && r.headers['access-control-allow-origin'] === 'https://app.example.com',
    'allowed origin gets an exact-match CORS header');
  r = await request(p2, { method: 'OPTIONS', pathname: '/navigate', headers: { Origin: 'https://app.example.com' } });
  assert(r.status === 204 && r.headers['access-control-allow-origin'] === 'https://app.example.com', 'preflight allowed for listed origin');
  await closeServer(s2);

  // Token
  const s3 = createServer({ token: 'sekret' });
  const p3 = await listen(s3);
  r = await request(p3);
  assert(r.status === 401, 'token required: missing token → 401');
  r = await request(p3, { headers: { Authorization: 'Bearer wrong' } });
  assert(r.status === 401, 'token required: wrong token → 401');
  r = await request(p3, { headers: { Authorization: 'Bearer sekret' } });
  assert(r.status === 200, 'token required: correct token → 200');
  await closeServer(s3);
}

// ─── Navigation scheme, uploads, body limit (real browser) ───────────────────

async function testNavigateAndUpload() {
  console.log('\n🌐 Navigate / upload confinement');

  const formHtml = fs.readFileSync(path.join(__dirname, 'fixtures', 'form.html'), 'utf8');
  const site = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(formHtml);
  });
  const sitePort = await listen(site);

  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-upload-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-outside-'));
  fs.writeFileSync(path.join(uploadDir, 'resume.pdf'), '%PDF-1.4 inside');
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'top secret');
  fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(uploadDir, 'link.txt'));

  const server = createServer({ uploadDir });
  const port = await listen(server);

  try {
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,<h1>x</h1>', 'about:blank', 'not a url']) {
      const r = await post(port, '/navigate', { url: bad });
      assert(r.status === 400, `navigate refuses ${bad.slice(0, 28)}`);
    }

    const ok = await post(port, '/navigate', { url: `http://127.0.0.1:${sitePort}/` });
    assert(ok.status === 200 && ok.json.success, 'navigate allows http://');

    const elements = ok.json.elements || {};
    const fileRef = Number(Object.keys(elements).find((k) => elements[k].semantic === 'file'));
    assert(Number.isFinite(fileRef), 'found the file input ref');

    let r = await post(port, '/upload', { ref: fileRef, files: '/etc/passwd' });
    assert(r.status === 403, 'upload refuses an absolute path outside the directory');
    r = await post(port, '/upload', { ref: fileRef, files: '../' + path.basename(outsideDir) + '/secret.txt' });
    assert(r.status === 403, 'upload refuses ../ traversal');
    r = await post(port, '/upload', { ref: fileRef, files: 'link.txt' });
    assert(r.status === 403, 'upload refuses a symlink that escapes the directory');
    r = await post(port, '/upload', { ref: fileRef, files: ['resume.pdf', '/etc/passwd'] });
    assert(r.status === 403, 'one bad path rejects the whole batch');
    r = await post(port, '/upload', { ref: fileRef, files: 'resume.pdf' });
    assert(r.status === 200 && r.json.success, 'upload accepts a file inside the directory');

    // Body limit
    r = await request(port, {
      method: 'POST', pathname: '/navigate', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://x', pad: 'a'.repeat(1024 * 1024 + 10) }),
    }).catch((e) => ({ status: 'closed', err: e }));
    assert(r.status === 413 || r.status === 'closed', 'oversized body is rejected');

    r = await request(port, { method: 'POST', pathname: '/navigate', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
    assert(r.status === 400, 'malformed JSON → 400');
  } finally {
    await post(port, '/close', {}).catch(() => {});
    await closeServer(server);
    await closeServer(site);
    fs.rmSync(uploadDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }

}

function testUploadDisabledUnit() {
  console.log('\n📁 Upload policy (unit)');
  const { TextWebServer } = require('../src/server');
  const noDir = new TextWebServer({});
  const res = noDir.resolveUploadPaths('a.txt');
  assert(res.error && /disabled/i.test(res.error), 'no --upload-dir → uploads disabled with a helpful message');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-up2-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  const withDir = new TextWebServer({ uploadDir: dir });
  const good = withDir.resolveUploadPaths(['a.txt']);
  assert(good.paths && good.paths[0] === path.join(dir, 'a.txt'), 'relative path resolves inside the directory');
  assert(withDir.resolveUploadPaths('').error, 'empty path rejected');
  assert(withDir.resolveUploadPaths([42]).error, 'non-string path rejected');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ─── Chromium sandbox flag ───────────────────────────────────────────────────

function testSandbox() {
  console.log('\n📦 Chromium sandbox is opt-out only when needed');
  const saved = process.env.TEXTWEB_NO_SANDBOX;
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  try {
    delete process.env.TEXTWEB_NO_SANDBOX;
    const auto = new AgentBrowser({})._launchArgs();
    assert(isRoot ? auto.includes('--no-sandbox') : auto.length === 0,
      `auto: ${isRoot ? 'root → --no-sandbox' : 'non-root → sandbox stays on'}`);
    assert(new AgentBrowser({ noSandbox: true })._launchArgs().includes('--no-sandbox'), 'noSandbox:true adds the flag');
    assert(new AgentBrowser({ noSandbox: false })._launchArgs().length === 0, 'noSandbox:false keeps sandbox');
    process.env.TEXTWEB_NO_SANDBOX = '1';
    assert(new AgentBrowser({})._launchArgs().includes('--no-sandbox'), 'TEXTWEB_NO_SANDBOX=1 adds the flag');
    process.env.TEXTWEB_NO_SANDBOX = '0';
    assert(new AgentBrowser({})._launchArgs().length === 0, 'TEXTWEB_NO_SANDBOX=0 keeps sandbox');
  } finally {
    if (saved === undefined) delete process.env.TEXTWEB_NO_SANDBOX; else process.env.TEXTWEB_NO_SANDBOX = saved;
  }
}

// ─── MCP: starts instantly, reports missing Chromium without dying ───────────

function mcpSession(env) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'index.js')], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const waiting = new Map();
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line); // throws if anything but JSON-RPC reaches stdout
      if (waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    }
  });
  let nextId = 1;
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 20000);
    waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { child, call, stderr: () => stderr };
}

async function testMcpMissingChromium() {
  console.log('\n🧩 MCP with Chromium missing');
  const emptyBrowsers = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-nobrowser-'));
  const s = mcpSession({ PLAYWRIGHT_BROWSERS_PATH: emptyBrowsers, TEXTWEB_SKIP_BROWSER_INSTALL: '1' });
  try {
    const t0 = Date.now();
    const init = await s.call('initialize', {});
    assert(init.result && init.result.serverInfo.version === pkg.version, `serverInfo.version matches package.json (${pkg.version})`);
    assert(Date.now() - t0 < 5000, 'handshake is immediate (not blocked on browser install)');

    const call = await s.call('tools/call', { name: 'textweb_navigate', arguments: { url: 'https://example.com' } });
    assert(call.result && call.result.isError === true, 'tool call reports an error instead of crashing the server');
    assert(/playwright install chromium/.test(call.result.content[0].text), 'error tells the user how to fix it');

    const ping = await s.call('ping', {});
    assert(ping.result !== undefined && s.child.exitCode === null, 'server is still alive after the failure');
    assert(s.stderr().includes('Chromium is not installed'), 'diagnostics went to stderr, not stdout');
  } finally {
    s.child.kill();
    fs.rmSync(emptyBrowsers, { recursive: true, force: true });
  }
}

function testInstallerTargetsInstalledPlaywright() {
  console.log('\n🔧 Installer uses the installed playwright');
  const found = findPlaywrightCli();
  const installed = require(path.join(path.dirname(require.resolve('playwright')), 'package.json')).version;
  assert(found && fs.existsSync(found.cli), 'finds playwright cli.js despite the exports map');
  assert(found && found.version === installed, `cli version (${found && found.version}) matches the installed playwright (${installed}) — no npx drift`);
}

async function testLibraryLaunchMessage() {
  console.log('\n📚 Library launch error is actionable');
  const emptyBrowsers = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-nobrowser2-'));
  const script = `
    const { AgentBrowser } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'browser'))});
    new AgentBrowser({}).launch().then(() => { console.log('LAUNCHED'); process.exit(0); },
      (e) => { console.log(JSON.stringify({ code: e.code, message: e.message })); process.exit(0); });
  `;
  const out = await new Promise((resolve) => {
    const c = spawn(process.execPath, ['-e', script], { env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: emptyBrowsers } });
    let o = '';
    c.stdout.on('data', (d) => (o += d));
    c.on('close', () => resolve(o.trim()));
  });
  fs.rmSync(emptyBrowsers, { recursive: true, force: true });
  let parsed = null;
  try { parsed = JSON.parse(out); } catch { /* ignore */ }
  assert(parsed && parsed.code === 'TEXTWEB_BROWSER_MISSING', 'launch() throws TEXTWEB_BROWSER_MISSING');
  assert(parsed && /npx playwright install chromium/.test(parsed.message), 'message names the fix');
}

async function run() {
  console.log('🧪 TextWeb — server hardening & first-run');
  testDefaults();
  await testGate();
  testUploadDisabledUnit();
  testSandbox();
  testInstallerTargetsInstalledPlaywright();
  await testNavigateAndUpload();
  await testMcpMissingChromium();
  await testLibraryLaunchMessage();

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
