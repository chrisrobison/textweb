# Changelog

All notable changes to `textweb`. This project follows semver; while on 0.x, a
minor bump (0.2 → 0.3) may contain breaking changes.

## 0.3.0

### Breaking changes

- **Default output is now `compact-hybrid`** in the CLI and MCP server: a
  whitespace-collapsed grid followed by a `--- refs ---` legend (href,
  aria-label, placeholder, value, role, state — only what the grid does not
  already show). Previously the default was the bare grid plus a verbose element
  list. Restore the old shape with `--output grid` (CLI) or `output: "grid"` (MCP).
- **The grid is compacted by default** (`compactGrid: true`). Empty gutters wider
  than 2 columns are collapsed and runs of blank rows become at most one. This
  also changes `result.view` for library users. Use `compactGrid: false`
  (`--no-compact-grid`, `compact_grid: false`) for strict proportional layout.
- **`textweb --serve` is secure by default** and no longer behaves like a public
  service:
  - binds `127.0.0.1` (was all interfaces) — use `--host`;
  - no `Access-Control-Allow-Origin: *` — use `--cors-origin`;
  - cross-origin requests and foreign `Host` headers are refused;
  - `/navigate` is `http`/`https` only (was: anything, including `file://`) — use `--allow-file-urls`;
  - `/upload` is disabled until `--upload-dir` is set, and is confined to it;
  - optional `--token` / `TEXTWEB_TOKEN` bearer auth.
- **The server no longer serves `/` or `/integrations/*`.** The experimental app
  runtime moved to `packages/app-runtime-prototype/` (not published to npm).
- **Chromium's sandbox is now on by default.** `--no-sandbox` was previously
  always passed. It is still applied automatically when running as root; set
  `noSandbox: true` / `TEXTWEB_NO_SANDBOX=1` otherwise if your environment needs it.
- **Node.js 20+** is now declared (`engines`); Playwright 1.65, which `^1.50`
  resolves to, requires it.

### Added

- **Adaptive column compression** — elastic, monotone pixel→column map so
  multi-column pages no longer render as mostly spaces.
- **Hybrid compact output** with a ref legend; `--output compact-hybrid`.
- **Modal / overlay isolation** (`isolateModals`, default on): an active modal
  is rendered alone under `=== ACTIVE MODAL [ref=…] ===`, background refs are
  suppressed, and controls hidden behind fixed overlays render as `⟨…⟩`.
- **Diff snapshots** (`diff`, `--diff`, `diff: true` over MCP/HTTP): after the
  first snapshot, only changed rows (with 2 lines of context) and added/removed
  refs are returned. Falls back to a full snapshot on navigation, layout-option
  changes, or when the diff would not be smaller. Refs stay stable across diffs.
- Render options on all MCP snapshot tools (`output`, `compact_grid`,
  `isolate_modals`, `diff`), HTTP endpoints, and the Node API.
- CLI: `--compact-grid/--no-compact-grid`, `--gutter`, `--isolate-modals/--no-isolate-modals`,
  `--diff`, `--host`, `--token`, `--cors-origin`, `--allow-file-urls`, `--upload-dir`.
- Package metadata (`engines`, `homepage`, `bugs`); `prepublishOnly` runs the offline test suite so third-party sites can never gate or break a publish.

### Fixed

- **MCP no longer fails on first run when Chromium is missing.** The handshake
  is immediate; Chromium is installed lazily on the first tool call (progress on
  stderr, stdout stays clean JSON-RPC) and failures are returned as tool errors
  instead of killing the server.
- **Auto-install fetched the wrong Chromium revision.** The installer could not
  resolve `playwright/cli.js` (blocked by the package `exports`) and fell back to
  `npx playwright`, which downloaded the *latest* Playwright's browser rather than
  the installed one — so a "successful" install still failed at launch.
- Library users get an actionable error (`TEXTWEB_BROWSER_MISSING`, or
  `TEXTWEB_BROWSER_DEPS` for missing system libraries) instead of a raw
  Playwright stack when Chromium is missing.
- MCP `serverInfo.version` was hard-coded at `0.2.2`; it now reads `package.json`.
- CLI REPL regex escapes were doubled (`\\s`, `\\n`), breaking command parsing.
- README used `textweb --serve 3000`; the port flag is `--port`.
- `test-live` asserted an `<h1>` that example.com no longer has.

### Known limitations

- Wrapped paragraphs still render as one long line.
- Content revealed by scroll animations (`opacity: 0` until scrolled) is not shown.
- Some card-style news layouts (e.g. theguardian.com) lose their headlines.
- The HTTP server does not defend against redirects to internal addresses.
- Sites behind bot protection (Cloudflare challenges etc.) return the challenge page.
- Modal heuristics are validated on fixtures plus a handful of real sites.
