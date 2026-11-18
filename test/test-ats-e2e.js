#!/usr/bin/env node
/**
 * TextWeb Test Suite — ATS Multi-step Fixture E2E
 */

const { AgentBrowser } = require('../src/browser');
const path = require('path');

const ATS_URL = `file://${path.join(__dirname, 'fixtures', 'ats-multistep.html')}`;
const STORAGE_FILE = path.join(__dirname, 'tmp-storage-state.json');
const RESUME_FILE = path.join(__dirname, '..', 'README.md');

let browser;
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

async function run() {
  console.log('\n🧪 ATS Multi-step E2E');
  browser = new AgentBrowser({ cols: 120 });
  await browser.launch();

  const nav = await browser.navigate(ATS_URL);
  assert((nav.view || '').toUpperCase().includes('APPLY FOR THIS JOB'), 'fixture loaded');

  // Step 1 fill by robust selectors
  await browser.fillBySelector('#first-name', 'Christopher');
  await browser.fillBySelector('#last-name', 'Robison');
  await browser.fillBySelector('#email', 'cdr@cdr2.com');
  await browser.fillBySelector('#phone', '4158106991');

  // Snapshot so refs exist, then assert via ref helper
  const snap1 = await browser.snapshot();
  const refs1 = Object.entries(snap1.elements);

  const firstRef = Number(refs1.find(([, el]) => el.selector.includes('#first-name'))?.[0]);
  const emailRef = Number(refs1.find(([, el]) => el.selector.includes('#email'))?.[0]);
  const nextRef = Number(refs1.find(([, el]) => el.selector.includes('#next-btn'))?.[0]);

  const firstAssert = await browser.assertField(firstRef, 'Christopher', { comparator: 'equals' });
  assert(firstAssert.pass, 'assert_field equals works on first name');

  const emailAssert = await browser.assertField(emailRef, '@cdr2.com', { comparator: 'includes' });
  assert(emailAssert.pass, 'assert_field includes works on email');

  await browser.click(nextRef);
  await browser.waitFor({ selector: '#step-2.active', timeoutMs: 5000 });
  const step2Active = await browser.evaluate(() => document.querySelector('#step-2')?.classList.contains('active'));
  assert(step2Active, 'wait_for selector reached step 2');

  await browser.fillBySelector('#location', 'San Francisco, CA');
  const snap2 = await browser.snapshot();
  const refs2 = Object.entries(snap2.elements);

  const authRef = Number(refs2.find(([, el]) => el.selector.includes('#authorized'))?.[0]);
  const uploadRef = Number(refs2.find(([, el]) => el.selector.includes('#resume'))?.[0]);
  const submitRef = Number(refs2.find(([, el]) => el.selector.includes('#submit-btn'))?.[0]);

  await browser.select(authRef, 'yes');
  await browser.upload(uploadRef, RESUME_FILE);
  await browser.fillBySelector('#notes', 'Led engineering orgs serving 20M+ DAU.');

  const locationRef = Number(Object.entries((await browser.snapshot()).elements)
    .find(([, el]) => el.selector.includes('#location'))?.[0]);
  const locationAssert = await browser.assertField(locationRef, 'San Francisco', { comparator: 'includes' });
  assert(locationAssert.pass, 'assert_field includes works on step 2 location');

  await browser.click(submitRef);
  await browser.waitFor({ text: 'Thank you for applying.', timeoutMs: 5000 });
  const doneActive = await browser.evaluate(() => document.querySelector('#done')?.classList.contains('active'));
  assert(doneActive, 'wait_for text reached confirmation');

  // storage state save/load smoke
  const saved = await browser.saveStorageState(STORAGE_FILE);
  assert(saved.saved, 'storage state saved');

  const loaded = await browser.loadStorageState(STORAGE_FILE);
  assert(loaded.loaded, 'storage state loaded');

  const nav2 = await browser.navigate(ATS_URL);
  assert((nav2.view || '').toUpperCase().includes('APPLY FOR THIS JOB'), 'browser still functional after load storage state');

  await browser.close();

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch(async (err) => {
  console.error('\n❌ E2E test crashed:', err);
  failed++;
  if (browser) await browser.close();
  process.exit(1);
});
