'use strict';

/**
 * ensure-browser.js
 *
 * Checks whether Playwright's Chromium is installed and, when running
 * in an interactive terminal, offers to install it automatically.
 *
 * All output goes to stderr so it never pollutes stdout-based protocols
 * (e.g. the MCP JSON-RPC transport) — including the installer's own output,
 * which is redirected to stderr.
 *
 * Options:
 *   autoInstall    Install without prompting when there is no TTY (used by the
 *                  MCP server, which has no one to ask). Set
 *                  TEXTWEB_SKIP_BROWSER_INSTALL=1 to forbid this.
 *   exitOnFailure  true (default): print a message and process.exit(1).
 *                  false: throw an Error instead (for servers that should stay
 *                  up and report the problem to their client).
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const readline = require('readline');

function ask(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.question(prompt, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function log(msg) {
  process.stderr.write(msg + '\n');
}

function isInstalled() {
  try {
    const { chromium } = require('playwright');
    const execPath = chromium.executablePath();
    return fs.existsSync(execPath);
  } catch {
    return false;
  }
}

/**
 * Locate the playwright CLI that belongs to the *installed* playwright, so the
 * browser revision we download is the one `chromium.launch()` will look for.
 *
 * `require.resolve('playwright/cli.js')` is blocked by the package's "exports"
 * map, and the old fallback (plain `npx playwright`) fetched whatever version
 * was newest on npm — a different Chromium revision than the one installed —
 * so a "successful" install still left launch() failing. Resolve via the
 * exported main entry instead (cli.js sits next to it).
 */
function findPlaywrightCli() {
  try {
    const cli = path.join(path.dirname(require.resolve('playwright')), 'cli.js');
    if (fs.existsSync(cli)) return { cli, version: require(path.join(path.dirname(cli), 'package.json')).version };
  } catch { /* fall through */ }
  return null;
}

function install() {
  const found = findPlaywrightCli();
  // stdin ignored; stdout AND stderr both go to our stderr (fd 2) so the
  // installer can never write into an MCP stdout stream.
  const stdio = ['ignore', 2, 2];
  const result = found
    ? spawnSync(process.execPath, [found.cli, 'install', 'chromium'], { stdio })
    : spawnSync('npx', ['--yes', 'playwright', 'install', 'chromium'], { stdio, shell: true });

  return result.status === 0;
}

async function ensureBrowser(options = {}) {
  const exitOnFailure = options.exitOnFailure !== false;
  const fail = (message) => {
    if (exitOnFailure) process.exit(1);
    throw new Error(message);
  };
  const MANUAL = 'Run:  npx playwright install chromium';

  if (isInstalled()) return;

  log('');
  log('⚠  Playwright Chromium is not installed — textweb needs it to browse the web.');

  const skip = process.env.TEXTWEB_SKIP_BROWSER_INSTALL === '1';

  if (process.stdin.isTTY && !options.autoInstall) {
    const answer = await ask('   Install it now? (Y/n) ');
    if (answer.toLowerCase() === 'n') {
      log('');
      log('   ' + MANUAL);
      log('');
      return fail(`Chromium is not installed. ${MANUAL}`);
    }
  } else if (options.autoInstall && !skip) {
    log('   Installing automatically (set TEXTWEB_SKIP_BROWSER_INSTALL=1 to disable).');
  } else {
    log('');
    log('   ' + MANUAL);
    log('');
    return fail(`Chromium is not installed. ${MANUAL}`);
  }

  log('');
  log('   Installing Chromium — this can take a minute the first time…');
  log('');

  if (!install()) {
    log('');
    log('   Installation failed. ' + MANUAL);
    log('');
    return fail(`Chromium installation failed. ${MANUAL}`);
  }

  log('');
  log('✓  Chromium installed successfully!');
  log('');
}

module.exports = { ensureBrowser, findPlaywrightCli };
