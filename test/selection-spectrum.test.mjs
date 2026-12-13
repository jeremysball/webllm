import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {openSettings} from './helpers/settings.mjs';

function luminance(cssColor) {
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(cssColor);
  assert.ok(rgb, `expected an opaque computed sRGB color: ${cssColor}`);
  return rgb.slice(1).reduce((sum, value, i) => {
    const c = Number(value) / 255;
    const linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    return sum + [0.2126, 0.7152, 0.0722][i] * linear;
  }, 0);
}

function contrast(t, label, foreground, background) {
  const fg = luminance(foreground);
  const bg = luminance(background);
  const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  const report = `${label}: ${foreground} on ${background}, ${ratio.toFixed(2)}:1`;
  assert.ok(ratio >= 4.5, report);
  t.diagnostic(report);
}

function rowStyle(row) {
  return row.evaluate(el => {
    const css = getComputedStyle(el);
    return {
      ink: css.color, plate: css.backgroundColor, art: css.backgroundImage,
      size: css.backgroundSize, animation: css.animationName,
      focused: el.matches(':focus-visible'), outline: css.outlineColor,
      outlineWidth: parseFloat(css.outlineWidth),
      outlineStyle: css.outlineStyle, forced: css.forcedColorAdjust,
    };
  });
}

async function quiet(row) {
  const style = await rowStyle(row);
  assert.equal(style.art, 'none');
  assert.equal(style.animation, 'none');
  return style;
}

async function keyboardFocus(t, row, label, forced = false) {
  await row.and(row.page().locator(':focus-visible')).waitFor();
  const style = await quiet(row);
  assert.ok(style.focused, `${label} has keyboard focus`);
  assert.equal(style.outlineStyle, 'solid');
  assert.ok(style.outlineWidth >= 2);
  if (!forced) {
    contrast(t, `${label} focus outline`, style.outline, style.plate);
    contrast(t, `${label} focused label`, style.ink, style.plate);
  }
}

async function edge(t, row, label, reduced = false) {
  const rest = await rowStyle(row);
  await row.hover();
  const hover = await rowStyle(row);
  const solidPlate = `linear-gradient(${hover.plate}, ${hover.plate}), `;
  assert.ok(hover.art.startsWith(solidPlate), `${label}: ${hover.art}`);
  const spectrum = hover.art.slice(solidPlate.length);
  assert.match(spectrum, /^repeating-linear-gradient/);
  assert.equal(new Set(spectrum.match(/rgb\(\d+, \d+, \d+\)/g)).size, 12);
  assert.equal(hover.size, 'calc(100% - 4px) calc(100% - 4px), 200% 100%');
  assert.equal(hover.plate, rest.plate);
  assert.equal(hover.ink, rest.ink);
  contrast(t, `${label} hover label`, hover.ink, hover.plate);
  if (reduced) {
    assert.equal(hover.animation, 'none');
    t.diagnostic(`${label}: static Spectrum edge`);
    return;
  }

  assert.equal(hover.animation, 'selection-spectrum-sweep');
  const [duration, early, late] = await row.evaluate(async el => {
    const [motion] = el.getAnimations();
    const {duration} = motion.effect.getComputedTiming();
    motion.pause();
    await motion.ready;
    const position = fraction => {
      motion.currentTime = duration * fraction;
      return parseFloat(getComputedStyle(el).backgroundPositionX.split(',')[1]);
    };
    return [duration, position(0.25), position(0.75)];
  });
  assert.ok(duration >= 6000, `${label} edge must move slowly`);
  // The second layer is 2x the row width: decreasing its position moves right.
  assert.ok(early > late, `${label} did not move left to right`);
  t.diagnostic(`${label}: ${duration}ms sweep, positions ${early}% → ${late}%`);
}

async function committed(t, row, label) {
  const style = await quiet(row);
  assert.equal(style.focused, false);
  contrast(t, `${label} committed label`, style.ink, style.plate);
  const mark = await row.evaluate(el => {
    if (el.localName === 'option') {
      const css = getComputedStyle(el, '::checkmark');
      return {ink: css.color, shown: css.display !== 'none' &&
        css.content !== 'none'};
    }
    const icon = el.shadowRoot.querySelector('[part="checked-icon"]');
    const css = getComputedStyle(icon);
    if (el.localName === 'wa-radio') {
      return {ink: css.backgroundColor, shown: css.clipPath !== 'none',
        plate: getComputedStyle(icon.parentElement).backgroundColor};
    }
    return {ink: css.color, shown: icon.localName === 'wa-icon' &&
      css.visibility === 'visible'};
  });
  assert.ok(mark.shown, `${label} committed check must be visible`);
  contrast(t, `${label} committed check`, mark.ink, mark.plate ?? style.plate);
}

async function capture(page, name) {
  if (process.env.CAPTURE_DIR) {
    await page.screenshot({path: `${process.env.CAPTURE_DIR}/${name}.png`});
  }
}

test('Spectrum follows mouse hover, not selection, keyboard, or touch',
  {timeout: 60000}, async t => {
    const server = spawn(process.execPath, ['server.mjs'], {
      env: {...process.env, PORT: '0'},
    });
    t.after(() => server.kill());
    const [line] = await once(server.stdout, 'data');
    const origin = 'http://' + String(line).match(/127\.0\.0\.1:\d+/)[0];
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args: ['--no-sandbox'],
    });
    t.after(() => browser.close());

    for (const [name, options] of [
      ['ink', {}], ['paper', {}], ['reduced', {reducedMotion: 'reduce'}],
      ['forced', {forcedColors: 'active'}], ['hybrid', {hasTouch: true}],
      ['touch', {hasTouch: true, isMobile: true,
        viewport: {width: 390, height: 844}}],
    ]) await t.test(name, async t => {
      const context = await browser.newContext({
        viewport: {width: 1366, height: 844}, serviceWorkers: 'block',
        permissions: ['clipboard-read', 'clipboard-write'], ...options,
      });
      t.after(() => context.close());
      await context.route('**/*', route =>
        new URL(route.request().url()).origin === origin
          ? route.continue() : route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.addInitScript(paper => {
        if (paper) localStorage.setItem('k2-paper', '1');
        Object.defineProperty(navigator, 'ml', {value: {}});
      }, name === 'paper');
      await page.goto(origin + '/wllama/');

      if (name === 'ink' || name === 'paper') {
        const prompt = page.locator('#prompt');
        await prompt.fill('native selection preserves copy');
        await prompt.press('Control+KeyA');
        await prompt.press('Control+KeyC');
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
          'native selection preserves copy');
        const selection = await prompt.evaluate(el => {
          const css = getComputedStyle(el, '::selection');
          return [el.selectionStart, el.selectionEnd, css.backgroundImage,
            css.color, css.backgroundColor];
        });
        assert.deepEqual(selection.slice(0, 3), [0, 31, 'none']);
        contrast(t, 'selected prompt text', selection[3], selection[4]);
      }

      await openSettings(page);
      // The runtime picker uses wa-select. Toys retains a native backend menu.
      const toys = page.locator('#settings-toys-tab');
      const backend = page.locator('#photo-backend');
      const radio = page.locator('wa-radio[value=small-hint]');
      const regular = page.locator('wa-radio[value=regular]');
      const reading = page.locator('wa-select[label=Reading]');
      const display = reading.locator('[part=display-input]');
      const waOption = reading.locator('wa-option[value=public-sans]');
      const fontSettings = page.getByText('Reading font', {exact: true});
      const moveToPublicSans = async () => {
        const options = await reading.locator('wa-option').evaluateAll(rows =>
          rows.filter(row => !row.disabled).map(row => row.value));
        const target = options.indexOf('public-sans');
        assert.ok(target > 0);
        await page.keyboard.press('Home');
        for (let i = 0; i < target; i++) await page.keyboard.press('ArrowDown');
      };
      await fontSettings.press('Space');
      await regular.and(page.locator('[aria-checked=true]')).waitFor();
      assert.equal(await backend.evaluate(el => getComputedStyle(el).appearance),
        name === 'forced' ? 'auto' : 'base-select');

      if (name === 'forced') {
        await radio.hover();
        await quiet(radio);
        assert.equal((await quiet(regular)).forced, 'auto');
        await display.press('Enter');
        await waOption.hover();
        await quiet(waOption);
        await moveToPublicSans();
        await keyboardFocus(t, waOption, 'WA option', true);
        await capture(page, 'forced-wa-option-focus');
        await page.keyboard.press('Escape');
        await toys.click();
        await backend.selectOption('cpu');
        assert.equal(await backend.inputValue(), 'cpu');
        return;
      }

      if (name === 'hybrid' || name === 'touch') {
        if (name === 'hybrid') await edge(t, radio, 'hybrid mouse radio');
        await radio.tap();
        await radio.and(page.locator('[aria-checked=true]')).waitFor();
        await quiet(radio);
        await display.tap();
        await waOption.tap();
        await waOption.waitFor({state: 'hidden'});
        assert.equal(await waOption.getAttribute('aria-selected'), 'true');
        await display.tap();
        await waOption.waitFor();
        await quiet(waOption);
        await display.tap();
        await waOption.waitFor({state: 'hidden'});
        await fontSettings.tap();
        await toys.tap();
        await backend.tap();
        await backend.locator('option[value=cpu]').tap();
        assert.equal(await backend.inputValue(), 'cpu');
        await backend.tap();
        await page.locator('#photo-backend:open').waitFor();
        await quiet(backend.locator('option:checked'));
        await capture(page, `${name}-native-committed`);
        assert.ok(await page.evaluate(() =>
          document.documentElement.scrollWidth <= innerWidth));
        return;
      }

      const reduced = name === 'reduced';
      const trigger = await quiet(backend);
      contrast(t, 'closed native trigger', trigger.ink, trigger.plate);
      await quiet(radio);
      await edge(t, radio, 'WA radio', reduced);
      await capture(page, `${name}-wa-radio-hover`);
      await quiet(regular);
      await page.mouse.move(2, 2);
      await quiet(radio);
      await regular.press('ArrowRight');
      await radio.and(page.locator('[aria-checked=true]')).waitFor();
      await keyboardFocus(t, radio, 'WA radio');
      await display.focus();
      await committed(t, radio, 'WA radio');

      await display.press('Enter');
      await waOption.waitFor();
      await quiet(waOption);
      await edge(t, waOption, 'WA option', reduced);
      await capture(page, `${name}-wa-option-hover`);
      await page.mouse.move(2, 2);
      await quiet(waOption);
      await waOption.hover();
      await moveToPublicSans();
      await keyboardFocus(t, waOption, 'WA option');
      assert.equal(await waOption.getAttribute('aria-selected'), 'false');
      await page.keyboard.press('Enter');
      await waOption.waitFor({state: 'hidden'});
      await display.press('Enter');
      await waOption.waitFor();
      await page.keyboard.press('Home');
      await waOption.and(page.locator('[aria-selected=true]')).waitFor();
      await committed(t, waOption, 'WA option');
      await page.keyboard.press('Escape');
      await waOption.waitFor({state: 'hidden'});
      await fontSettings.press('Space');

      await toys.click();
      await backend.press('Space');
      const checked = backend.locator('option[value=npu]');
      const nativeOption = backend.locator('option[value=cpu]');
      await page.locator('#photo-backend:open').waitFor();
      await quiet(nativeOption);
      await edge(t, nativeOption, 'native option', reduced);
      await quiet(checked);
      await capture(page, `${name}-native-hover`);
      await page.mouse.move(2, 2);
      await quiet(nativeOption);
      await nativeOption.hover();
      await page.keyboard.press('End');
      await keyboardFocus(t, nativeOption, 'native option');
      assert.equal(await backend.inputValue(), 'npu');
      await capture(page, `${name}-native-keyboard`);
      await page.keyboard.press('Enter');
      assert.equal(await backend.inputValue(), 'cpu');
      await backend.press('Space');
      await page.locator('#photo-backend:open').waitFor();
      await page.keyboard.press('Home');
      await committed(t, backend.locator('option:checked'), 'native option');
      await capture(page, `${name}-native-committed`);
    });
  });
