# App Runtime Prototype (experimental)

> **Status: experimental / unsupported.** This is an early scaffold for a
> manifest-driven user runtime shell. It is **not** part of the published
> `textweb` package (the root `files` whitelist excludes `packages/`), it has no
> stability guarantees, and the core TextWeb engine, CLI, REST server and MCP
> server do not depend on it.

It was developed alongside TextWeb and lived in the main repo until it was
separated so it stops muddying the scope of the core renderer.

## What is here

| Path | Purpose |
|------|---------|
| `src/manifest.js` | App manifest validator (`validateAppManifest`, `assertValidAppManifest`) |
| `src/topics.js` | PAN topic contract and lifecycle-event mapping |
| `src/integrations-server.js` | Standalone server: serves the shell and implements the `/integrations/*` hooks |
| `shell/app-shell.html`, `shell/app-shell.js` | Runtime shell: left nav + tabbed content |
| `shell/sample-app.json` | Sample manifest |
| `test/` | Manifest/topic unit tests and the integration-hook tests |

The shell uses [LARC](https://github.com/larcjs/larc) PAN (`@larcjs/core-lite`)
for in-page events. It is loaded at runtime from a CDN (`esm.sh`), with a local
fallback bus if that fails — so this package has **no npm dependencies**.

## Run it

```bash
cd packages/app-runtime-prototype
npm start            # http://localhost:3100/  (serves the shell + integration hooks)
npm test             # manifest + integration tests (no browser needed)
```

## Integration actions

- `POST /integrations/sync_saved_form`
- `POST /integrations/save_manifest`
- `POST /integrations/upsert_nav_item`
- `POST /integrations/runtime_state`

Generated files (`manifests/`, `generated-components.json`) are written into
`shell/` by default; pass `appRuntimeDir` to `createServer()` to change that.

## Migration notes

Before this split the same code lived in the core repo:

| Before | Now |
|--------|-----|
| `src/app-runtime/*` | `packages/app-runtime-prototype/src/` |
| `canvas/app-runtime/*` | `packages/app-runtime-prototype/shell/` |
| `test/app-runtime-manifest.js`, `test/runtime-integrations.js` | `packages/app-runtime-prototype/test/` |
| `textweb --serve` handling `/integrations/*` and serving `/` | `npm start` in this package (port 3100) |
