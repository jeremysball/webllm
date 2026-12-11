import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { openSettings } from './helpers/settings.mjs';

function contrast(first,second) {
  const luma = color => color.match(/\d+/g).slice(0,3).map(Number)
    .map(value => value/255).map(value => value <= 0.04045
      ? value/12.92 : ((value+0.055)/1.055)**2.4)
    .reduce((sum,value,index) => sum+value*[0.2126,0.7152,0.0722][index],0);
  const values = [luma(first),luma(second)].sort((a,b)=>b-a);
  return (values[0]+0.05)/(values[1]+0.05);
}

test('Terminal package actions have breathing room without changing focus',
  {timeout:30000}, async t => {
    const server=spawn(process.execPath,['server.mjs'],{
      env:{...process.env,PORT:'0'},
    });
    t.after(()=>server.kill());
    const [address]=await once(server.stdout,'data');
    const origin=process.env.SPACING_REFERENCE ||
      'http://'+String(address).match(/127\.0\.0\.1:\d+/)[0];
    const browser=await chromium.launch({
      executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',
      args:['--no-sandbox'],
    });
    t.after(()=>browser.close());
    const checks=[];
    for(const width of [390,1366]) for(const paper of [false,true]) {
      const page=await browser.newPage({
        viewport:{width,height:844},serviceWorkers:'block',
      });
      if(paper) await page.addInitScript(()=>localStorage.setItem('k2-paper','1'));
      await page.goto(origin+'/wllama/');
      await openSettings(page);
      await page.locator('#model-settings > summary').click();
      const panel=page.locator('#terminal-packages-panel');
      const summary=panel.locator('summary');
      await summary.click();
      await page.getByText('No Terminal runtime installed.',{exact:true}).waitFor();
      const action=panel.locator('wa-button#import');
      const button=action.getByRole('button',{name:'Import Terminal ZIP'});
      const appStatus=page.locator('#app-status');
      const divider=await appStatus.boundingBox();
      const bounds=await button.boundingBox();
      assert.ok(divider && bounds);
      const gap=divider.y-(bounds.y+bounds.height);
      const measure=await button.evaluate(node=>{
        const style=getComputedStyle(node);
        return {color:style.color, background:style.backgroundColor};
      });
      const body=await panel.locator('webllm-terminal-packages p').first()
        .evaluate(node=>getComputedStyle(node).color);
      const dialog=await page.locator('#settings-dialog')
        .evaluate(node=>getComputedStyle(node).backgroundColor);
      await summary.focus();
      await page.keyboard.press('Tab');
      const focus=await button.evaluate(node=>node.matches(':focus-visible') &&
        getComputedStyle(node).outlineStyle==='solid');
      if(process.env.CAPTURE_DIR) await page.locator('#settings-dialog')
        .screenshot({path:process.env.CAPTURE_DIR+'/spacing-'+width+
          (paper?'-paper':'-dark')+'.png'});
      await summary.click();
      const collapsed=(await appStatus.boundingBox()).y-
        (await panel.boundingBox()).y;
      checks.push({width,paper,gap,focus,collapsed,
        actionContrast:contrast(measure.color,measure.background),
        bodyContrast:contrast(body,dialog)});
      await page.close();
    }
    t.diagnostic(JSON.stringify(checks));
    for(const row of checks) {
      assert.ok(row.gap>=12 && row.gap<=18,JSON.stringify(row));
      assert.equal(row.focus,true);
      assert.ok(row.collapsed<=48);
      assert.ok(row.actionContrast>=4.5 && row.bodyContrast>=4.5);
    }
  });
