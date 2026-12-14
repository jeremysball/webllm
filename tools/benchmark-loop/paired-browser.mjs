// Dedicated test browser only. The agent owns this disposable tab.
// Normal interactive tabs always wait for the user's Reload click.
import {chromium} from 'playwright-core';

const token = process.env.WEBLLM_BENCH_TOKEN;
if (!token) throw new Error('Pairing token required.');
delete process.env.WEBLLM_BENCH_TOKEN;
const origin = 'http://127.0.0.1:' + Number(process.env.PORT || 18774);
const collector = 'http://127.0.0.1:' + Number(process.env.COLLECTOR_PORT || 8797);
const browser = await chromium.launch({chromiumSandbox:true,
  executablePath:process.env.CHROMIUM_PATH || chromium.executablePath()});
try {
  const page = await browser.newPage();
  await page.goto(origin + '/wllama/');
  while (!page.isClosed()) {
    await page.waitForFunction(()=>/^(Ready for offline use|App saved for offline use)/
      .test(document.querySelector('#offline-status')?.textContent ?? ''),
      null,{timeout:60000});
    await page.evaluate(({origin,collector,token})=>{
      if (location.origin !== origin || location.pathname !== '/wllama/') {
        throw new Error('Unexpected origin or path.');
      }
      document.querySelector('#loop-url').value = collector;
      const field = document.querySelector('#loop-token');
      field.value = token;
      document.querySelector('#loop-connect').click();
      field.value = '';
    },{origin,collector,token});
    await page.waitForFunction(()=>document.querySelector('#loop-status')
      .textContent.includes('acknowledged'),null,{timeout:15000});
    console.log('Paired',await page.locator('meta[name="offline-release"]').getAttribute('content'));
    await page.waitForFunction(()=>!document.querySelector('#reload-app').hidden &&
      !document.querySelector('#chat-form button[type=submit]').disabled &&
      document.querySelector('#terminal-cancel')?.hidden !== false,
      null,{timeout:0,polling:500});
    // Let the receiver acknowledge the worker transition before leaving.
    await Promise.all([page.waitForEvent('load'), page.locator('#reload-app').click()]);
  }
} finally {
  await browser.close();
}
