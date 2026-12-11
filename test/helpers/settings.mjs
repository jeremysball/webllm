export async function openSettings(page) {
  const dialog = page.getByRole('dialog', {name:'Settings', exact:true});
  if (await dialog.isVisible()) return;
  await page.locator('webllm-settings-menu summary').click();
  await page.locator('#models-control').click();
  await dialog.waitFor();
}

export async function closeSettings(page) {
  const dialog = page.getByRole('dialog', {name:'Settings', exact:true});
  if (!(await dialog.isVisible())) return;
  await page.keyboard.press('Escape');
  await page.locator('#settings-dialog').waitFor({state:'hidden'});
  await page.locator('#prepare-feedback-home #prepare-feedback')
    .waitFor({state:'attached'});
}
