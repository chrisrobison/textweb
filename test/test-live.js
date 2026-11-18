#!/usr/bin/env node
/**
 * TextWeb Test Suite — Live Sites
 * Tests against stable public sites to verify real-world rendering.
 * Requires network access.
 */

const { AgentBrowser } = require('../src/browser');

let passed = 0;
let failed = 0;
let skipped = 0;
let browser;

function assert(condition, name) {
  if (condition) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    console.error(`  ❌ ${name}`);
  }
}

function assertIncludes(haystack, needle, name) {
  assert(haystack.includes(needle), name || `should include "${needle}"`);
}

function assertGt(a, b, name) {
  assert(a > b, `${name} (${a} > ${b})`);
}

async function setup() {
  browser = new AgentBrowser({ cols: 120 });
  await browser.launch();
}

async function teardown() {
  await browser.close();
}

// ─── Hacker News ──────────────────────────────────────────────────────────────

async function testHackerNews() {
  console.log('\n🟧 Hacker News (news.ycombinator.com)');

  try {
    const result = await browser.navigate('https://news.ycombinator.com');

    assert(result.view, 'renders a view');
    assertIncludes(result.view, 'Hacker News', 'contains site title');
    assert(result.meta.url.includes('news.ycombinator.com'), 'correct URL');

    // HN always has numbered stories with links
    const refs = Object.keys(result.elements);
    assertGt(refs.length, 20, 'detects many interactive elements (links)');

    // Should have links to stories
    const links = refs.filter(r => result.elements[r].tag === 'a');
    assertGt(links.length, 15, 'finds many links');

    // Ref markers should be in the view
    assert(/\[\d+\]/.test(result.view), 'view contains [ref] markers');

    // Should be able to query specific elements
    const storyLinks = await browser.query('.titleline a');
    assertGt(storyLinks.length, 0, 'query finds story title links');

    // Screenshot should work
    const png = await browser.screenshot();
    assertGt(png.length, 5000, 'screenshot has substantial content');

    // getCurrentUrl works
    assert(browser.getCurrentUrl().includes('ycombinator'), 'getCurrentUrl correct');

  } catch (err) {
    console.error(`  ⚠️  HN test failed: ${err.message}`);
    failed++;
  }
}

// ─── Example.com (ultra-stable) ───────────────────────────────────────────────

async function testExampleCom() {
  console.log('\n🌐 example.com');

  try {
    const result = await browser.navigate('https://example.com');

    // Third-party page: assert only on what has stayed stable (the page was
    // redesigned once already — it lost its <h1> and "More information" link).
    assertIncludes(result.view, 'documentation', 'renders body text');

    const refs = Object.keys(result.elements);
    assert(refs.length >= 1, 'detects the link');

    // The one link should be to iana.org
    const link = result.elements[refs.find(r => result.elements[r].tag === 'a')];
    assert(link && link.href && link.href.includes('iana.org'), 'link points to iana.org');

    // Meta
    assert(result.meta.title === 'Example Domain', 'title is correct');
    assertGt(result.meta.charW, 0, 'charW measured');
    assertGt(result.meta.charH, 0, 'charH measured');

  } catch (err) {
    console.error(`  ⚠️  example.com test failed: ${err.message}`);
    failed++;
  }
}

// ─── Wikipedia (complex layout) ───────────────────────────────────────────────

async function testWikipedia() {
  console.log('\n📚 Wikipedia (simple page)');

  try {
    const result = await browser.navigate('https://en.wikipedia.org/wiki/Hello_world');

    assert(result.view, 'renders a view');
    // Wikipedia should have the article title somewhere
    const hasTitle = result.view.includes('Hello') || result.view.includes('hello');
    assert(hasTitle, 'contains article content');

    const refs = Object.keys(result.elements);
    assertGt(refs.length, 10, 'detects many elements');

    // Wikipedia has lots of links
    const links = refs.filter(r => result.elements[r].tag === 'a');
    assertGt(links.length, 5, 'finds multiple links');

  } catch (err) {
    console.error(`  ⚠️  Wikipedia test failed: ${err.message}`);
    failed++;
  }
}

// ─── Interaction test on HN ───────────────────────────────────────────────────

async function testHNInteraction() {
  console.log('\n🖱️  HN Interaction (click "More" link)');

  try {
    const result = await browser.navigate('https://news.ycombinator.com');

    // Find the "More" link at bottom
    const refs = Object.keys(result.elements);
    const moreRef = refs.find(r => {
      const el = result.elements[r];
      return el.tag === 'a' && el.text && el.text.toLowerCase() === 'more';
    });

    if (!moreRef) {
      // Might need to scroll
      await browser.scroll('down');
      await browser.scroll('down');
      const r2 = await browser.snapshot();
      const refs2 = Object.keys(r2.elements);
      const moreRef2 = refs2.find(r => {
        const el = r2.elements[r];
        return el.tag === 'a' && el.text && el.text.toLowerCase() === 'more';
      });

      if (moreRef2) {
        const after = await browser.click(moreRef2);
        assert(after.view, 'clicking More loads page 2');
        assert(browser.getCurrentUrl().includes('p=2') || browser.getCurrentUrl().includes('news'), 'URL changed or still on HN');
      } else {
        skipped++;
        console.log('  ⏭️  "More" link not found (layout may vary)');
      }
    } else {
      const after = await browser.click(moreRef);
      assert(after.view, 'clicking More loads page 2');
    }
  } catch (err) {
    console.error(`  ⚠️  HN interaction test failed: ${err.message}`);
    failed++;
  }
}

// ─── Runner ───────────────────────────────────────────────────────────────────

async function run() {
  console.log('🧪 TextWeb Test Suite — Live Sites');
  console.log('   (requires network access)\n');

  try {
    await setup();

    await testExampleCom();
    await testHackerNews();
    await testWikipedia();
    await testHNInteraction();

  } catch (err) {
    console.error('\n💥 Fatal error:', err.message);
    failed++;
  } finally {
    await teardown();
  }

  console.log(`\n${'─'.repeat(50)}`);
  console.log(`Results: ${passed} passed, ${failed} failed, ${skipped} skipped, ${passed + failed + skipped} total`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
