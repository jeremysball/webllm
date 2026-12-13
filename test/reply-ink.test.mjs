import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {serveBrowserEntry,streamingModel} from './helpers/browser-entry.mjs';
import {trialBuild} from '../scripts/ink-trial.mjs';

const glass = process.env.TEST_INK_GLASS === '1';
test('Ink reads an answer without changing saved Markdown or follow-up context',
  {timeout:20000},async t=>{
    const trial = await trialBuild(glass);
    const url = await serveBrowserEntry(t,{
      offline:false,plugins:[streamingModel,...trial.plugins],extraCSS:trial.css,
    });
    const browser = await chromium.launch({args:['--no-sandbox'],
      executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium'});
    t.after(()=>browser.close());
    const errors = [];
    const answer = 'The **first** answer.\n\n```js\n1 + 2\n```\n';
    for (const width of [390,1280]) {
      const page = await browser.newPage({viewport:{width,height:844}});
      page.setDefaultTimeout(3500);
      page.on('pageerror',err=>errors.push(err.message));
      await page.addInitScript(text=>{
        localStorage.setItem('k2-horizon-model-v1',JSON.stringify({
          model:'0.9B/1B-Q4_K_M',backend:'cpu',
        }));
        window.streamChat=async ({messages,onData})=>{
          window.seen=messages;
          const send=(content,finish_reason)=>onData({
            choices:[{delta:{content},finish_reason}],
          });
          if(messages.length>1)return send('Again','stop');
          send(text.slice(0,6));
          await new Promise(resolve=>{window.advance=resolve});
          send(text.slice(6),'stop');
        };
      },answer);
      await page.goto(url);
      const toggle = page.locator('#ink-toggle');
      await toggle.click();
      const panel=page.locator('#ink-panel');
      assert.equal(await panel.locator('lw-ink-trace').count(),Number(glass));
      const mode=name=>panel.getByRole('group',{name:'Ink effect'})
        .getByRole('button',{name,exact:true});
      if(glass) {
        await mode('Bloom').click();
        await panel.getByRole('button',{name:'Loupe',exact:true}).click();
      }
      await mode('Cut').click();
      await panel.getByRole('button',{name:'Done'}).click();
      const prompt = page.locator('#prompt');
      const submit=async msg=>{await prompt.fill(msg);await prompt.press('Control+Enter')};
      await submit('First');
      await page.locator('#output').filter({hasText:'The **'}).waitFor();
      if(glass)await page.locator('#ink-live lw-ink-trace').waitFor();
      await page.evaluate(()=>window.advance());
      const code=page.locator('#conversation pre code');
      await code.waitFor();
      assert.equal((await code.innerText()).trim(),'1 + 2');
      const saved=()=>page.evaluate(()=>localStorage.getItem('k2-horizon-chat-v1'));
      const original=await saved();
      assert.equal(JSON.parse(original).messages.at(-1).content,answer);
      if(glass){
        const slider=page.locator('#ink-live').getByRole('slider');
        await slider.press('End');
        assert.equal(await page.locator('.ink-excerpt').textContent(),answer);
        await slider.press('Home');
        assert.equal(await page.locator('.ink-excerpt').textContent(),'');
        await slider.press('End');
      }
      await toggle.click();
      await panel.getByRole('slider').press('Home');
      await mode('Edge').click();
      await panel.getByRole('slider').press('End');
      assert.equal(await panel.locator('.ink-preview').textContent(),answer);
      assert.equal(await saved(),original);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await toggle.click();
      await submit('Next');
      await page.locator('#conversation').getByText('Again',{exact:true}).waitFor();
      assert.deepEqual(await page.evaluate(()=>window.seen.map(m=>m.content)),
        ['First',answer,'Next']);
      await page.locator('#new-chat').click();
      assert.ok(await page.locator('#ink-live').isHidden());
      await page.close();
    }
    assert.deepEqual(errors,[]);
  });
