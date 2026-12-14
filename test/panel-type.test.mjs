import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { openSettings } from './helpers/settings.mjs';

test('matching panel headings use the loaded Offhand face on desktop and mobile', {timeout:15000}, async t => {
  const server = spawn(process.execPath, ['server.mjs'], {env:{...process.env, PORT:'0'}});
  t.after(() => server.kill());
  const [address] = await Promise.race([
    once(server.stdout, 'data'),
    once(server, 'exit').then(([code]) => {
      throw new Error('Fixture server exited before listening: ' + code);
    }),
  ]);
  const url = 'http://' + String(address).match(/127\.0\.0\.1:\d+/)[0] + '/wllama/';
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage({serviceWorkers:'block'});
  await page.route('**/*', route => {
    const request = new URL(route.request().url());
    return request.origin === new URL(url).origin ? route.continue() : route.abort();
  });
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    if (localStorage.getItem('k2-horizon-chat-v1')) return;
    localStorage.setItem('k2-horizon-chat-v1', JSON.stringify({
      messages: [],
      entries: [
        {role: 'user', content: 'What does this command print?'},
        {role: 'assistant', content: 'Try this:\n```sh\nprintf hi\n```'},
      ],
    }));
  });
  await page.goto(url);
  await openSettings(page);
  const panels = page.locator('#settings-dialog');
  const evidence = {};
  for (const width of [390,1366]) {
    await page.setViewportSize({width,height:844});
    const actual = await panels.evaluate(async section => {
      await document.fonts.ready;
      return {
        loaded: [...document.fonts].some(font => font.family === 'Offhand' && font.status === 'loaded'),
        headings:[...section.querySelectorAll('.settings-panel > summary')].map(node => {
          const computed = getComputedStyle(node);
          return [node.textContent, computed.fontFamily, computed.fontSize, computed.fontWeight, computed.lineHeight];
        }),
      };
    });
    evidence[width] = actual;
    if (process.env.CAPTURE_DIR) {
      await panels.screenshot({path:process.env.CAPTURE_DIR + '/panel-type-' + width + '.png'});
    }
  }
  t.diagnostic(JSON.stringify(evidence));
  for (const actual of Object.values(evidence)) {
    assert.equal(actual.loaded, true);
    assert.deepEqual(actual.headings.map(([label])=>label), [
      'Model settings', 'Prepacked INT4 source', 'Generation', 'Reading font',
      'Terminal packages', 'App status', 'Device diagnostics',
    ]);
    for (const [label,family,size,weight,line] of actual.headings) {
      assert.match(family,/^Offhand\b/,label);
      assert.deepEqual([size,weight,line],actual.headings[0].slice(2),label);
    }
  }

  const settings = panels.locator('webllm-reading-font');
  const sample = settings.locator('.reading-prose');
  const prose = page.locator('#conversation .reading-prose');
  const code = page.locator('#conversation pre code');
  const codeSample = settings.locator('.typography-code-sample');
  const metadata = page.locator('#model-runtime');
  const unrelated = page.locator('html, #chat-heading, .message-label, ' +
    '#conversation .message-prose, #chat-form textarea');
  const headings = panels.locator('#settings-title, .settings-panel > summary');
  const reading = settings.getByRole('combobox', {name: 'Reading'});
  const mono = settings.getByRole('combobox', {name: 'Code / Terminal'});
  const choose = async (select, label) => {
    await select.click();
    await settings.getByRole('option', {name: label, exact: true}).click();
  };
  const typography = locator =>
    locator.evaluateAll(nodes => nodes.map(node => {
      const style = getComputedStyle(node);
      return [style.fontFamily, style.fontSize, style.lineHeight,
        style.letterSpacing, style.color];
    }));
  const panel = panels.getByText('Reading font', {exact: true});
  const optedInRoot = page.locator('html[data-reading-font="public-sans"]');
  await panel.click();
  await sample.waitFor();
  const baseline = await typography(prose);
  assert.equal(baseline.length, 2);
  assert.equal(await page.locator('html').getAttribute('data-reading-font'), 'lexica');
  for (const [family] of baseline) assert.match(family, /^"Lexica Ultralegible",/);
  const codeBaseline = await typography(code);
  assert.equal(codeBaseline.length, 1);
  const headingBaseline = await typography(headings);
  const sampleBaseline = await typography(sample);
  const codeSampleBaseline = await typography(codeSample);
  const metadataBaseline = await typography(metadata);
  const unrelatedBaseline = await typography(unrelated);
  await choose(reading, 'Public Sans 2.001');
  await optedInRoot.waitFor({state: 'attached'});
  const optedIn = await typography(prose);
  assert.equal(optedIn.length, baseline.length);
  for (const [i, [family, ...metrics]] of optedIn.entries()) {
    assert.match(family, /^"?Public Sans"?[, ]/);
    assert.deepEqual(metrics, baseline[i].slice(1));
  }
  assert.match((await typography(sample))[0][0], /^"?Public Sans"?[, ]/);
  const faces = await sample.evaluate(async () => {
    const descriptors = [
      'normal 400', 'normal 700', 'italic 400', 'italic 700',
    ];
    const loaded = await Promise.all(descriptors.map(descriptor =>
      document.fonts.load(`${descriptor} 16px "Public Sans"`, 'North Loop')));
    return loaded.map(matches => matches.map(face =>
      [face.style, face.weight, face.status].join(' ')));
  });
  assert.deepEqual(faces, [
    ['normal 400 loaded'], ['normal 700 loaded'],
    ['italic 400 loaded'], ['italic 700 loaded'],
  ]);
  assert.deepEqual(await typography(code), codeBaseline);
  assert.deepEqual(await typography(headings), headingBaseline);
  await page.reload();
  await openSettings(page);
  await panel.click();
  await prose.last().waitFor();
  assert.deepEqual(await typography(prose), optedIn);
  await choose(reading, 'System');
  await page.locator('html[data-reading-font]').waitFor({state: 'detached'});
  const withoutLexica = rows => rows.map(([family, ...metrics]) =>
    [family.replace(/^"Lexica Ultralegible", /, ''), ...metrics]);
  assert.match(sampleBaseline[0][0], /^"Lexica Ultralegible", /);
  assert.deepEqual(await typography(prose), withoutLexica(baseline));
  assert.deepEqual(await typography(sample), withoutLexica(sampleBaseline));
  assert.deepEqual(await typography(code), codeBaseline);
  assert.deepEqual(await typography(headings), headingBaseline);

  for (const [label, family] of [
    ['IBM Plex Sans', 'IBM Plex Sans'],
    ['Source Sans 3', 'Source Sans 3'],
    ['Atkinson Hyperlegible Next', 'Atkinson Hyperlegible Next'],
  ]) {
    await choose(reading, label);
    const actual = await typography(prose);
    assert.equal(actual.length, 2);
    for (const [index, [stack, ...metrics]] of actual.entries()) {
      assert.equal(stack.split(',')[0].replaceAll('"', ''), family);
      assert.deepEqual(metrics, baseline[index].slice(1));
    }
    assert.equal((await typography(sample))[0][0].split(',')[0]
      .replaceAll('"', ''), family);
    const loaded = await page.evaluate(async font => {
      const descriptors = font === 'IBM Plex Sans'
        ? ['normal 400', 'normal 700', 'italic 400', 'italic 700']
        : ['normal 400'];
      return Promise.all(descriptors.map(async descriptor => {
        const matches = await document.fonts.load(
          `${descriptor} 16px "${font}"`, 'North Loop');
        return matches.map(face => `${face.style} ${face.weight} ${face.status}`);
      }));
    }, family);
    assert.deepEqual(loaded, family === 'IBM Plex Sans' ? faces
      : [['normal 400 loaded']]);
    assert.deepEqual(await typography(code), codeBaseline);
  }

  const chosenReading = await typography(prose);
  for (const family of ['IBM Plex Mono', 'JetBrains Mono']) {
    await choose(mono, family);
    for (const [locator, before] of [
      [code, codeBaseline], [codeSample, codeSampleBaseline],
      [metadata, metadataBaseline],
    ]) {
      const actual = await typography(locator);
      assert.ok(actual.length > 0);
      for (const [index, [stack, ...metrics]] of actual.entries()) {
        assert.equal(stack.split(',')[0].replaceAll('"', ''), family);
        assert.deepEqual(metrics, before[index].slice(1));
      }
    }
    assert.deepEqual(await typography(prose), chosenReading);
    assert.deepEqual(await typography(unrelated), unrelatedBaseline);
    assert.deepEqual(await typography(headings), headingBaseline);
  }
  const chosenMono = await typography(code);
  await page.reload();
  await openSettings(page);
  await panel.click();
  assert.deepEqual(await typography(code), chosenMono);
  assert.deepEqual(await typography(prose), chosenReading);
  await choose(mono, 'System');
  assert.deepEqual(await typography(code), codeBaseline);
  assert.deepEqual(await typography(prose), chosenReading);
  await page.setViewportSize({width:390,height:844});
  await choose(reading, 'IBM Plex Sans');
  await choose(mono, 'IBM Plex Mono');
  await sample.evaluate(async () => { await document.fonts.ready; });
  assert.match((await typography(sample))[0][0], /IBM Plex Sans/);
  assert.match((await typography(codeSample))[0][0], /IBM Plex Mono/);
  assert.ok(await panels.evaluate(p => p.scrollWidth <= p.clientWidth));
  if (process.env.CAPTURE_DIR) await panels.screenshot({
    path: process.env.CAPTURE_DIR + '/typography-plex-390.png',
  });
});
