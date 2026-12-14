import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = async path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('send arrow matches the screenshot-era Dec13 bundle', async () => {
  const cold = await read('public/cold-press.mjs');
  assert.match(cold, /const arrow = 'M-9 9L8 -8 M-7 -8H8V7'/);
  assert.match(cold, /<path class="mark split blue" d="\$\{arrow\}"/);
  assert.match(cold, /<path class="mark split rose" d="\$\{arrow\}"/);
  assert.match(cold, /<path class="mark" d="\$\{arrow\}"/);
  assert.match(cold, /\.mark\{stroke:var\(--ink\);stroke-width:3\.3;stroke-linecap:round/);
  assert.match(cold, /\.key\{position:relative;align-self:end;justify-self:end;width:60px;height:60px\}/);
  assert.match(cold, /margin:8px!important/);
  assert.match(cold, /380ms cubic-bezier\(\.2,1\.65,\.32,1\)/);
  assert.match(cold, /96ms cubic-bezier\(\.18,\.6,\.24,1\)/);
  assert.doesNotMatch(cold, /M-8 8L8/);
  assert.doesNotMatch(cold, /--violet|press-lens/);
});

test('composer caustic is one filled band, not a hairline fan', async () => {
  const wave = await read('public/standing-wave.mjs');
  assert.doesNotMatch(wave, /for\(let j=0;j<=18;j\+\+\)/);
  assert.match(wave, /const band=new Path2D\(\)/);
  assert.match(wave, /g\.fill\(band\)/);
  assert.match(wave, /imageSmoothingQuality='high'/);
  const water = await read('public/water-state.mjs');
  assert.match(water, /tiny\?128:174,tiny\?216:368/);
});

test('combo boxes start values 12px from the inline-start border', async () => {
  const picker = await read('public/components/runtime-picker.ts');
  assert.match(picker, /--wa-form-control-padding-inline: 12px/);
  assert.match(picker, /wa-option::part\(label\) \{\s+padding-inline-start: 12px/);
  const fonts = await read('public/components/reading-font-settings.ts');
  assert.match(fonts, /--wa-form-control-padding-inline: 12px/);
  const html = await read('public/index.html');
  assert.match(html, /select \{ padding-inline-start: 12px; padding-inline-end: 2\.25rem \}/);
});
