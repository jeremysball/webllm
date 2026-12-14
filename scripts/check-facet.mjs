import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'

// Run against the built app. Hold downloads so no weights are needed.
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium'
})
try {
  const page = await browser.newPage({
    viewport: {width:390,height:844}, serviceWorkers:'block'
  })
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(process.argv[2]).origin)
      return route.continue()
    return route.abort()
  })
  await page.goto(process.argv[2])
  const field = page.locator('#prompt')
  const press = page.locator('lw-press')
  const palette = async expected => {
    assert.equal(await press.getAttribute('data-facet'),expected)
  }
  await field.fill('Hello')
  await palette('ember')
  await field.fill('   ')
  await palette('silver')
  await page.locator('[data-draft]').first().click()
  await palette('ember')
  await field.fill('')
  await palette('silver')
  await page.evaluate(() =>
    sessionStorage.setItem('webllm-update-draft','Restored'))
  await page.reload()
  await field.waitFor()
  assert.equal(await field.inputValue(),'Restored')
  await palette('ember')
  const sent = await field.evaluate(f => {
    f.form.requestSubmit()
    const host = f.closest('lw-press')
    return [host.dataset.facet,host.hasAttribute('busy'),f.value]
  })
  assert.deepEqual(sent,['silver',true,''])
  console.log('Facet states passed')
} finally {
  await browser.close()
}
