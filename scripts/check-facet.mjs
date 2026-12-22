import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'

// Run against the built app. Cold Send must not attempt a download.
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium'
})
try {
  const page = await browser.newPage({
    viewport: {width:390,height:844}, serviceWorkers:'block'
  })
  await page.addInitScript(() => localStorage.setItem('k2-horizon-model-v1',
    JSON.stringify({model:'0.9B/1B-Q4_K_M',backend:'cpu'})))
  const external = []
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(process.argv[2]).origin)
      return route.continue()
    external.push(route.request().url())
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
  assert.deepEqual(sent,['silver',true,'Restored'])
  await page.locator('#chat-prepare-model').waitFor()
  assert.equal(await field.inputValue(),'Restored')
  assert.equal(await page.locator('#conversation .message--user').count(),0)
  await palette('ember')
  assert.deepEqual(external,[])
  console.log('Facet states passed')
} finally {
  await browser.close()
}
