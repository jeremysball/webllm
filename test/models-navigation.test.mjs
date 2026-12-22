import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

test('Models opens in place without discarding draft or Terminal', {timeout:30000},async t=>{
  const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:'0'}});
  t.after(()=>server.kill());
  const [address]=await once(server.stdout,'data');
  const origin='http://'+String(address).match(/127\.0\.0\.1:\d+/)[0];
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const [path,width] of [['/wllama/latest',390],['/wllama/',1440],['/wllama/#model-settings',390]]){
    const page=await browser.newPage({serviceWorkers:'block',viewport:{width,height:844}});
    await page.route('**/omp-runtime/release.json',route=>route.fulfill({json:{version:'omp-read-1',terminal:true}}));
    await page.goto(origin+path);
    await page.locator('#prompt').fill('Unsaved test draft');
    await page.locator('#terminal-tab').click();
    const models=page.getByText('Models',{exact:true});
    await models.focus();
    await page.keyboard.press('Enter');
    await page.waitForLoadState('domcontentloaded');
    assert.equal(page.url(),origin+path,'Models must not navigate: '+path);
    const summary=page.locator('#model-settings > summary');
    assert.equal(await page.locator('#model-settings').evaluate(e=>e.open),true);
    assert.equal(await summary.evaluate(e=>document.activeElement===e),true);
    assert.equal(await summary.evaluate(e=>{const r=e.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight}),true);
    assert.equal(await page.locator('#terminal-panel').isVisible(),true);
    assert.equal(await page.locator('#prompt').inputValue(),'Unsaved test draft');
    await page.close();
  }
});
