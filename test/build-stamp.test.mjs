import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

test('build time localizes with a keyboard UTC tooltip and static UTC fallback', async t => {
  const html = await readFile('public/index.bundled.html', 'utf8');
  const sw = await readFile('public/sw.bundled.js', 'utf8');
  const release = html.match(/name="offline-release" content="([0-9a-f]{64})"/)?.[1];
  assert.ok(release);
  assert.ok(sw.includes('const release = "' + release + '"'));
  const server = spawn(process.execPath, ['server.mjs'], {env:{...process.env,PORT:'0'}});
  t.after(() => server.kill());
  const [address] = await once(server.stdout, 'data');
  const origin = 'http://' + String(address).match(/127\.0\.0\.1:\d+/)[0];
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium', args:['--no-sandbox']});
  t.after(() => browser.close());
  const cases = [['America/New_York',true,390], ['Asia/Kolkata',true,1366], ['UTC',false,390]];
  for (const [timezoneId, javaScriptEnabled, width] of cases) {
    const page = await browser.newPage({
      viewport:{width,height:844}, locale:'en-US', timezoneId, javaScriptEnabled,
      serviceWorkers:'block', reducedMotion:'reduce',
    });
    const external = [];
    await page.route('**/*', route => {
      if (route.request().url().startsWith(origin + '/')) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    await page.goto(origin + '/wllama/');
    const footer = page.locator('footer #build-timestamp');
    const time = footer.locator(javaScriptEnabled ? '#built-time' : 'time');
    await time.waitFor();
    assert.equal(await time.count(),1);
    const iso = await time.getAttribute('datetime');
    assert.match(iso,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const utc = iso.slice(0,19).replace('T',' ') + ' UTC';
    const expected = javaScriptEnabled ? new Intl.DateTimeFormat('en-US', {
      timeZone:timezoneId, year:'numeric', month:'short', day:'numeric',
      hour:'numeric', minute:'2-digit', second:'2-digit', timeZoneName:'short',
    }).format(new Date(iso)) : utc;
    assert.equal((await time.innerText()).trim(), expected);
    assert.equal(await footer.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    if (process.env.CAPTURE_DIR) await footer.screenshot({path:`${process.env.CAPTURE_DIR}/build-stamp-${width}-${javaScriptEnabled}.png`});
    if (javaScriptEnabled) {
      await page.locator('#check-npu').evaluate(node => node.closest('details').open = false);
      const tooltip = footer.locator('wa-tooltip');
      await time.press('Tab');
      await page.keyboard.press('Shift+Tab');
      assert.ok(await time.evaluate(node => node.getRootNode().activeElement === node && node.matches(':focus-visible')));
      const body = tooltip.locator('[part="body"]');
      await body.waitFor();
      assert.equal((await tooltip.textContent()).trim(),utc);
      if (process.env.CAPTURE_DIR) await body.screenshot({path:`${process.env.CAPTURE_DIR}/utc-tooltip-${width}.png`});
      assert.match(await time.getAttribute('aria-labelledby'),/^built-local\s+wa-tooltip-/);
      const accessible = await footer.ariaSnapshot();
      assert.ok(accessible.includes(expected));
      await page.keyboard.press('Escape');
      await body.waitFor({state:'hidden'});
    }
    assert.deepEqual(external,[]);
    await page.close();
  }
});
