/**
 * App Runtime prototype server (EXPERIMENTAL).
 *
 * Serves the runtime shell and implements the `/integrations/:action` hooks the
 * shell calls (save a manifest, sync a saved form, upsert a nav item, read
 * runtime state). Extracted from the core TextWeb HTTP server so the core
 * package carries none of this. It has no dependency on the TextWeb browser.
 */

const http = require('http');
const url = require('url');
const path = require('path');
const fs = require('fs/promises');
const { assertValidAppManifest } = require('./manifest');

const DEFAULT_SHELL_DIR = path.join(__dirname, '..', 'shell');

class AppRuntimeServer {
  constructor(options = {}) {
    this.options = {
      // Directory that is served statically AND where manifests/components are written.
      appRuntimeDir: options.appRuntimeDir || DEFAULT_SHELL_DIR,
    };
  }

  parseBody(req) {
    return new Promise((resolve, reject) => {
      let body = '';
      req.on('data', chunk => { body += chunk.toString(); });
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

  sendJSON(res, data, status = 200) {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end(JSON.stringify(data, null, 2));
  }

  sendError(res, message, status = 400) {
    this.sendJSON(res, { error: message }, status);
  }

  async handleRequest(req, res) {
    const { pathname } = url.parse(req.url, true);
    const method = req.method;

    if (method === 'OPTIONS') {
      res.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });
      return res.end();
    }

    try {
      if (pathname === '/health') {
        return this.sendJSON(res, { status: 'ok', prototype: 'app-runtime' });
      }

      if (method === 'GET' && this.isAppRuntimePath(pathname)) {
        return await this.handleAppRuntimeStatic(req, res, pathname);
      }

      if (pathname.startsWith('/integrations/')) {
        if (method === 'POST') {
          const action = decodeURIComponent(pathname.replace('/integrations/', '') || '');
          return await this.handleIntegrationAction(req, res, action);
        }
        return this.sendError(res, `Method ${method} not allowed for ${pathname}`, 405);
      }

      return this.sendError(res, 'Not found', 404);
    } catch (error) {
      console.error('Request error:', error);
      return this.sendError(res, error.message, 500);
    }
  }

  isAppRuntimePath(pathname) {
    return pathname === '/' || pathname === '/app-runtime' || pathname.startsWith('/app-runtime/');
  }

  contentTypeFor(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.html') return 'text/html; charset=utf-8';
    if (ext === '.js' || ext === '.mjs') return 'application/javascript; charset=utf-8';
    if (ext === '.json') return 'application/json; charset=utf-8';
    if (ext === '.css') return 'text/css; charset=utf-8';
    if (ext === '.svg') return 'image/svg+xml';
    return 'text/plain; charset=utf-8';
  }

  async handleAppRuntimeStatic(req, res, pathname) {
    let relative = pathname;
    if (relative === '/' || relative === '/app-runtime') {
      relative = '/app-runtime/app-shell.html';
    }

    const runtimeRoot = path.resolve(this.options.appRuntimeDir);
    const runtimeRelative = relative.replace(/^\/app-runtime\/?/, '');
    const candidate = path.resolve(path.join(runtimeRoot, runtimeRelative));
    // Stay inside the runtime directory (path.sep guards sibling-prefix escapes).
    if (candidate !== runtimeRoot && !candidate.startsWith(runtimeRoot + path.sep)) {
      return this.sendError(res, 'Not found', 404);
    }

    try {
      const data = await fs.readFile(candidate);
      res.writeHead(200, {
        'Content-Type': this.contentTypeFor(candidate),
        'Access-Control-Allow-Origin': '*'
      });
      res.end(data);
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'EISDIR')) {
        return this.sendError(res, 'Not found', 404);
      }
      throw error;
    }
  }

  runtimePath(...segments) {
    return path.join(this.options.appRuntimeDir, ...segments);
  }

  sanitizeFileName(name, fallback = 'app.manifest.json') {
    const candidate = String(name || '').trim();
    const safe = candidate
      .replace(/[^a-zA-Z0-9._-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^\.+/, '');
    if (!safe) return fallback;
    return safe.endsWith('.json') ? safe : `${safe}.json`;
  }

  async readJSON(filePath, defaultValue) {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return JSON.parse(raw);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return defaultValue;
      }
      throw error;
    }
  }

  async writeJSON(filePath, value) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  }

  findNavItemById(items, id) {
    for (const item of items) {
      if (item.id === id) return item;
      if (Array.isArray(item.children)) {
        const child = this.findNavItemById(item.children, id);
        if (child) return child;
      }
    }
    return null;
  }

  async handleIntegrationAction(req, res, action) {
    const body = await this.parseBody(req);
    const handlers = {
      sync_saved_form: this.handleIntegrationSyncSavedForm.bind(this),
      save_manifest: this.handleIntegrationSaveManifest.bind(this),
      upsert_nav_item: this.handleIntegrationUpsertNavItem.bind(this),
      runtime_state: this.handleIntegrationRuntimeState.bind(this)
    };

    const handler = handlers[action];
    if (!handler) {
      return this.sendError(res, `Unknown integration action: ${action}`, 404);
    }

    const result = await handler(body);
    this.sendJSON(res, { success: true, action, result });
  }

  async handleIntegrationSyncSavedForm(body) {
    const componentId = String(body.componentId || '').trim();
    if (!componentId) {
      throw new Error('componentId is required');
    }
    if (!Array.isArray(body.schema)) {
      throw new Error('schema must be an array');
    }

    const targetPath = this.runtimePath('generated-components.json');
    const current = await this.readJSON(targetPath, []);
    const next = current.filter(entry => entry.id !== componentId);
    next.push({
      id: componentId,
      label: String(body.label || componentId),
      schema: body.schema,
      updatedAt: new Date().toISOString()
    });
    await this.writeJSON(targetPath, next);
    return { saved: true, path: targetPath, total: next.length };
  }

  async handleIntegrationSaveManifest(body) {
    const manifest = body.manifest;
    assertValidAppManifest(manifest);

    const fileName = this.sanitizeFileName(body.fileName, `${manifest.app.id}.json`);
    const targetPath = this.runtimePath('manifests', fileName);
    await this.writeJSON(targetPath, manifest);
    return { saved: true, path: targetPath, fileName };
  }

  async handleIntegrationUpsertNavItem(body) {
    const manifest = body.manifest;
    const navItem = body.navItem;
    const parentId = body.parentId ? String(body.parentId) : null;

    assertValidAppManifest(manifest);
    if (!navItem || typeof navItem !== 'object') {
      throw new Error('navItem is required');
    }
    if (!navItem.id || !navItem.label || !navItem.componentId) {
      throw new Error('navItem.id, navItem.label, and navItem.componentId are required');
    }

    const target = {
      id: String(navItem.id),
      label: String(navItem.label),
      componentId: String(navItem.componentId),
      events: navItem.events || undefined
    };

    let collection = manifest.navigation;
    if (parentId) {
      const parent = this.findNavItemById(manifest.navigation, parentId);
      if (!parent) {
        throw new Error(`parentId not found: ${parentId}`);
      }
      if (!Array.isArray(parent.children)) {
        parent.children = [];
      }
      collection = parent.children;
    }

    const existingIndex = collection.findIndex(item => item.id === target.id);
    if (existingIndex >= 0) {
      collection[existingIndex] = { ...collection[existingIndex], ...target };
    } else {
      collection.push(target);
    }

    assertValidAppManifest(manifest);
    return { saved: true, navItemId: target.id, parentId };
  }

  async handleIntegrationRuntimeState() {
    const componentPath = this.runtimePath('generated-components.json');
    const components = await this.readJSON(componentPath, []);
    return {
      generatedComponentsPath: componentPath,
      generatedComponents: components
    };
  }
}

function createServer(options = {}) {
  const app = new AppRuntimeServer(options);
  return http.createServer((req, res) => {
    app.handleRequest(req, res).catch(error => {
      console.error('Server error:', error);
      if (!res.headersSent) {
        app.sendError(res, 'Internal server error', 500);
      }
    });
  });
}

// `node src/integrations-server.js [port]` — start the prototype on :3100.
if (require.main === module) {
  const port = parseInt(process.argv[2], 10) || 3100;
  createServer().listen(port, () => {
    console.log(`App Runtime prototype (experimental) at http://localhost:${port}/`);
  });
}

module.exports = { createServer, AppRuntimeServer };
