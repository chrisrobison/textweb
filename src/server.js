/**
 * TextWeb HTTP Server - REST API for web rendering and interaction
 */

const http = require('http');
const url = require('url');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AgentBrowser } = require('./browser');
const { buildSnapshotPayload } = require('./output');

const DEFAULT_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB — request bodies are small JSON commands
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Strip the port from a Host header value ("localhost:3000" -> "localhost"). */
function hostnameOf(hostHeader) {
  if (!hostHeader) return '';
  const h = String(hostHeader).trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1); // [::1]:3000
  return h.split(':')[0];
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/**
 * Is `file` inside `dir`? Both are resolved through realpath so symlinks and
 * ".." segments cannot be used to escape.
 */
function isInside(dir, file) {
  try {
    const root = fs.realpathSync(dir);
    const real = fs.realpathSync(file);
    return real === root || real.startsWith(root + path.sep);
  } catch {
    return false;
  }
}

class TextWebServer {
  constructor(options = {}) {
    this.options = {
      cols: options.cols || 100,
      // rows is deprecated — height is dynamic
      timeout: options.timeout || 30000,
      compactGrid: options.compactGrid !== false,
      isolateModals: options.isolateModals !== false,
      ...options
    };

    // ── Security posture ────────────────────────────────────────────────
    // Secure by default: loopback only, no CORS, http(s) navigation only,
    // no file uploads from the server's filesystem unless a directory is
    // explicitly allowed. Each can be relaxed deliberately.
    this.security = {
      host: options.host || DEFAULT_HOST,
      // Origins allowed to call the API from a browser (exact match).
      corsOrigins: [].concat(options.corsOrigin || []).filter(Boolean),
      // Optional bearer token for every request.
      token: options.token || null,
      allowFileUrls: options.allowFileUrls === true,
      uploadDir: options.uploadDir ? path.resolve(options.uploadDir) : null,
    };
    
    this.browser = null;
    this.lastActivity = Date.now();
    
    // Start cleanup timer (close browser after inactivity)
    setInterval(() => {
      if (this.browser && Date.now() - this.lastActivity > 300000) { // 5 minutes
        this.closeBrowser();
      }
    }, 60000); // Check every minute
  }

  /**
   * Initialize browser if not already initialized
   */
  async initBrowser() {
    if (!this.browser) {
      this.browser = new AgentBrowser({
        cols: this.options.cols,
        compactGrid: this.options.compactGrid,
        gutterWidth: this.options.gutterWidth,
        isolateModals: this.options.isolateModals,
        headless: true,
        timeout: this.options.timeout
      });
    }
    this.lastActivity = Date.now();
  }

  /**
   * Close browser instance
   */
  async closeBrowser() {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
  }

  /**
   * Per-request render options. Accepted as top-level body fields or inside
   * body.options (compactGrid, gutterWidth, isolateModals, diff); for GET
   * requests, as query-string values ("true"/"false").
   */
  snapshotOptions(source = {}) {
    const merged = { ...(source.options || {}), ...source };
    const bool = (v) => (v === undefined ? undefined : v === true || v === 'true' || v === '1');
    const out = {
      diff: bool(merged.diff) === true,
      compactGrid: bool(merged.compactGrid),
      isolateModals: bool(merged.isolateModals),
    };
    if (merged.gutterWidth !== undefined && Number.isFinite(Number(merged.gutterWidth))) {
      out.gutterWidth = Number(merged.gutterWidth);
    }
    return out;
  }

  /**
   * Parse JSON body from request
   */
  parseBody(req) {
    return new Promise((resolve, reject) => {
      let body = '';
      let size = 0;
      req.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reject(new Error('Request body too large'));
          req.destroy();
          return;
        }
        body += chunk.toString();
      });
      req.on('end', () => {
        try {
          resolve(body ? JSON.parse(body) : {});
        } catch (error) {
          reject(new Error('Invalid JSON'));
        }
      });
      req.on('error', reject);
    });
  }

  /**
   * Send JSON response
   */
  sendJSON(res, data, status = 200) {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      ...this.corsHeaders(res.req)
    });
    
    // Convert Map to Object for JSON serialization
    if (data.elements && data.elements instanceof Map) {
      const elementsObj = {};
      for (const [key, value] of data.elements) {
        elementsObj[key] = value;
      }
      data.elements = elementsObj;
    }
    
    res.end(JSON.stringify(data, null, 2));
  }

  /**
   * Send error response
   */
  sendError(res, message, status = 400) {
    this.sendJSON(res, { error: message }, status);
  }

  /**
   * CORS headers. Only emitted for an Origin that was explicitly allowed via
   * `corsOrigin`; there is no wildcard.
   */
  corsHeaders(req) {
    const origin = req && req.headers && req.headers.origin;
    if (!origin || !this.security.corsOrigins.includes(origin)) return {};
    return {
      'Access-Control-Allow-Origin': origin,
      'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    };
  }

  /**
   * Handle CORS preflight requests
   */
  handleOptions(req, res) {
    res.writeHead(204, this.corsHeaders(req));
    res.end();
  }

  /**
   * Gate every request before routing. Returns an error string (and sets
   * `status`) when the request must be refused, or null to proceed.
   *
   *  - Host check (loopback binds only): defeats DNS-rebinding, where a
   *    hostile page resolves its own name to 127.0.0.1.
   *  - Origin check: a browser always sends Origin on cross-site POSTs, so a
   *    page the user happens to visit cannot drive this server (CSRF).
   *  - Bearer token, when configured.
   */
  authorize(req) {
    const { host, corsOrigins, token } = this.security;

    if (LOOPBACK_HOSTS.has(host) && !LOOPBACK_HOSTS.has(hostnameOf(req.headers.host))) {
      return { status: 403, message: 'Forbidden: unexpected Host header' };
    }

    const origin = req.headers.origin;
    if (origin && !corsOrigins.includes(origin)) {
      return { status: 403, message: 'Forbidden: cross-origin request not allowed' };
    }

    if (token) {
      const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
      if (!m || !safeEqual(m[1], token)) {
        return { status: 401, message: 'Unauthorized: valid bearer token required' };
      }
    }
    return null;
  }

  /**
   * Validate a URL passed to /navigate. Only http(s) by default — file://,
   * data:, javascript: etc. would expose the host filesystem or run script.
   */
  checkNavigateUrl(raw) {
    let parsed;
    try {
      parsed = new URL(String(raw));
    } catch {
      return 'Invalid URL';
    }
    const ok = parsed.protocol === 'http:' || parsed.protocol === 'https:' ||
      (this.security.allowFileUrls && parsed.protocol === 'file:');
    return ok ? null : `URL scheme "${parsed.protocol}" is not allowed (http and https only)`;
  }

  /**
   * Resolve upload paths against the configured upload directory. Returns
   * { paths } or { error }.
   */
  resolveUploadPaths(input) {
    const dir = this.security.uploadDir;
    if (!dir) {
      return { error: 'File upload is disabled. Start the server with --upload-dir <dir> to allow uploads from that directory.' };
    }
    const list = Array.isArray(input) ? input : [input];
    const paths = [];
    for (const p of list) {
      if (typeof p !== 'string' || !p) return { error: 'Each upload path must be a non-empty string' };
      const abs = path.resolve(dir, p);
      if (!isInside(dir, abs)) {
        return { error: `Upload path is outside the allowed upload directory: ${p}` };
      }
      paths.push(abs);
    }
    return { paths };
  }

  /**
   * Main request handler
   */
  async handleRequest(req, res) {
    const { pathname, query } = url.parse(req.url, true);
    const method = req.method;
    req.parsedQuery = query || {};

    const denied = this.authorize(req);
    if (denied) {
      return this.sendError(res, denied.message, denied.status);
    }

    // Handle CORS preflight
    if (method === 'OPTIONS') {
      return this.handleOptions(req, res);
    }

    try {
      switch (pathname) {
        case '/health':
          return this.handleHealth(req, res);
          
        case '/navigate':
          if (method === 'POST') {
            return await this.handleNavigate(req, res);
          }
          break;
          
        case '/click':
          if (method === 'POST') {
            return await this.handleClick(req, res);
          }
          break;
          
        case '/type':
          if (method === 'POST') {
            return await this.handleType(req, res);
          }
          break;
          
        case '/scroll':
          if (method === 'POST') {
            return await this.handleScroll(req, res);
          }
          break;
          
        case '/select':
          if (method === 'POST') {
            return await this.handleSelect(req, res);
          }
          break;

        case '/upload':
          if (method === 'POST') {
            return await this.handleUpload(req, res);
          }
          break;
          
        case '/snapshot':
          if (method === 'GET') {
            return await this.handleSnapshot(req, res);
          }
          break;
          
        case '/query':
          if (method === 'POST') {
            return await this.handleQuery(req, res);
          }
          break;
          
        case '/region':
          if (method === 'POST') {
            return await this.handleRegion(req, res);
          }
          break;
          
        case '/screenshot':
          if (method === 'POST') {
            return await this.handleScreenshot(req, res);
          }
          break;
          
        case '/close':
          if (method === 'POST') {
            return await this.handleClose(req, res);
          }
          break;
          
        default:
          this.sendError(res, 'Not found', 404);
          break;
      }
      
      this.sendError(res, `Method ${method} not allowed for ${pathname}`, 405);
      
    } catch (error) {
      if (error.message === 'Invalid JSON') return this.sendError(res, error.message, 400);
      if (error.message === 'Request body too large') return this.sendError(res, error.message, 413);
      console.error('Request error:', error);
      this.sendError(res, error.message, 500);
    }
  }

  /**
   * Health check endpoint
   */
  handleHealth(req, res) {
    this.sendJSON(res, {
      status: 'ok',
      timestamp: new Date().toISOString(),
      browser: this.browser ? 'initialized' : 'not initialized',
      lastActivity: new Date(this.lastActivity).toISOString()
    });
  }

  /**
   * Navigate to URL
   */
  async handleNavigate(req, res) {
    const body = await this.parseBody(req);
    const snap = this.snapshotOptions(body);
    
    if (!body.url) {
      return this.sendError(res, 'URL is required');
    }
    const urlProblem = this.checkNavigateUrl(body.url);
    if (urlProblem) {
      return this.sendError(res, urlProblem, 400);
    }
    
    await this.initBrowser();
    const result = await this.browser.navigate(body.url, { ...(body.options || {}), ...snap });
    
    this.sendJSON(res, {
      success: true,
      url: body.url,
      ...buildSnapshotPayload(result, { diff: snap.diff })
    });
  }

  /**
   * Click element
   */
  async handleClick(req, res) {
    const body = await this.parseBody(req);
    const snap = this.snapshotOptions(body);
    
    if (typeof body.ref !== 'number') {
      return this.sendError(res, 'Element reference (ref) is required');
    }
    
    if (!this.browser) {
      return this.sendError(res, 'Browser not initialized. Navigate to a page first.');
    }
    
    const result = await this.browser.click(body.ref, { ...(body.options || {}), ...snap });
    
    this.sendJSON(res, {
      success: true,
      action: 'click',
      ref: body.ref,
      ...buildSnapshotPayload(result, { diff: snap.diff })
    });
  }

  /**
   * Type text into element
   */
  async handleType(req, res) {
    const body = await this.parseBody(req);
    const snap = this.snapshotOptions(body);
    
    if (typeof body.ref !== 'number') {
      return this.sendError(res, 'Element reference (ref) is required');
    }
    
    if (!body.text) {
      return this.sendError(res, 'Text is required');
    }
    
    if (!this.browser) {
      return this.sendError(res, 'Browser not initialized. Navigate to a page first.');
    }
    
    const result = await this.browser.type(body.ref, body.text, { ...(body.options || {}), ...snap });
    
    this.sendJSON(res, {
      success: true,
      action: 'type',
      ref: body.ref,
      text: body.text,
      ...buildSnapshotPayload(result, { diff: snap.diff })
    });
  }

  /**
   * Scroll page
   */
  async handleScroll(req, res) {
    const body = await this.parseBody(req);
    const snap = this.snapshotOptions(body);
    
    const direction = body.direction || 'down';
    const amount = body.amount || 5;
    
    if (!this.browser) {
      return this.sendError(res, 'Browser not initialized. Navigate to a page first.');
    }
    
    const result = await this.browser.scroll(direction, amount, snap);
    
    this.sendJSON(res, {
      success: true,
      action: 'scroll',
      direction,
      amount,
      ...buildSnapshotPayload(result, { diff: snap.diff })
    });
  }

  /**
   * Select dropdown option
   */
  async handleSelect(req, res) {
    const body = await this.parseBody(req);
    const snap = this.snapshotOptions(body);
    
    if (typeof body.ref !== 'number') {
      return this.sendError(res, 'Element reference (ref) is required');
    }
    
    if (!body.value) {
      return this.sendError(res, 'Value is required');
    }
    
    if (!this.browser) {
      return this.sendError(res, 'Browser not initialized. Navigate to a page first.');
    }
    
    const result = await this.browser.select(body.ref, body.value, snap);
    
    this.sendJSON(res, {
      success: true,
      action: 'select',
      ref: body.ref,
      value: body.value,
      ...buildSnapshotPayload(result, { diff: snap.diff })
    });
  }

  async handleUpload(req, res) {
    const body = await this.parseBody(req);
    const snap = this.snapshotOptions(body);
    
    if (typeof body.ref !== 'number') {
      return this.sendError(res, 'Element reference (ref) is required');
    }
    const filePaths = body.files ?? body.path;
    if (!filePaths) {
      return this.sendError(res, 'files or path (string or array of file paths) is required');
    }
    if (!this.browser) {
      return this.sendError(res, 'Browser not initialized. Navigate to a page first.');
    }
    
    const resolved = this.resolveUploadPaths(filePaths);
    if (resolved.error) {
      return this.sendError(res, resolved.error, 403);
    }
    
    const result = await this.browser.upload(body.ref, resolved.paths, snap);
    
    this.sendJSON(res, {
      success: true,
      action: 'upload',
      ref: body.ref,
      ...buildSnapshotPayload(result, { diff: snap.diff })
    });
  }

  /**
   * Get current page snapshot
   */
  async handleSnapshot(req, res) {
    if (!this.browser) {
      return this.sendError(res, 'Browser not initialized. Navigate to a page first.');
    }
    
    const snap = this.snapshotOptions(req.parsedQuery);
    const result = await this.browser.snapshot(snap);
    
    this.sendJSON(res, {
      success: true,
      action: 'snapshot',
      url: this.browser.getCurrentUrl(),
      ...buildSnapshotPayload(result, { diff: snap.diff })
    });
  }

  /**
   * Query elements by selector
   */
  async handleQuery(req, res) {
    const body = await this.parseBody(req);
    
    if (!body.selector) {
      return this.sendError(res, 'CSS selector is required');
    }
    
    if (!this.browser) {
      return this.sendError(res, 'Browser not initialized. Navigate to a page first.');
    }
    
    const matches = await this.browser.query(body.selector);
    
    this.sendJSON(res, {
      success: true,
      action: 'query',
      selector: body.selector,
      matches
    });
  }

  /**
   * Read text from grid region
   */
  async handleRegion(req, res) {
    const body = await this.parseBody(req);
    
    const { r1, c1, r2, c2 } = body;
    
    if (typeof r1 !== 'number' || typeof c1 !== 'number' || 
        typeof r2 !== 'number' || typeof c2 !== 'number') {
      return this.sendError(res, 'Region coordinates (r1, c1, r2, c2) are required');
    }
    
    if (!this.browser) {
      return this.sendError(res, 'Browser not initialized. Navigate to a page first.');
    }
    
    const text = this.browser.readRegion(r1, c1, r2, c2);
    
    this.sendJSON(res, {
      success: true,
      action: 'region',
      coordinates: { r1, c1, r2, c2 },
      text
    });
  }

  /**
   * Take screenshot
   */
  async handleScreenshot(req, res) {
    if (!this.browser) {
      return this.sendError(res, 'Browser not initialized. Navigate to a page first.');
    }
    
    const body = await this.parseBody(req);
    const screenshot = await this.browser.screenshot(body.options);
    
    res.writeHead(200, {
      'Content-Type': 'image/png',
      ...this.corsHeaders(req)
    });
    res.end(screenshot);
  }

  /**
   * Close browser
   */
  async handleClose(req, res) {
    await this.closeBrowser();
    
    this.sendJSON(res, {
      success: true,
      action: 'close',
      message: 'Browser closed'
    });
  }
}

/**
 * Create HTTP server instance
 */
function createServer(options = {}) {
  const server = new TextWebServer(options);
  
  return http.createServer((req, res) => {
    server.handleRequest(req, res).catch(error => {
      console.error('Server error:', error);
      if (!res.headersSent) {
        server.sendError(res, 'Internal server error', 500);
      }
    });
  });
}

module.exports = { createServer, TextWebServer, DEFAULT_HOST };
