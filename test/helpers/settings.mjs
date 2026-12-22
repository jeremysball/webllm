export async function openSettings(page) {
  const dialog = page.getByRole('dialog', {name:'Settings', exact:true});
  if (await dialog.isVisible()) return;
  await page.locator('webllm-settings-menu summary').click();
  await page.locator('#models-control').click();
  await dialog.waitFor();
}

// The model/backend controls are wa-selects inside the
// webllm-runtime-picker shadow root. Drive them like a user picking
// an option: set the value, then dispatch change (the picker's own
// change handler validates and emits runtime-picker-change).
export async function selectRuntime(page, { model, backend } = {}) {
  // Capabilities load asynchronously; the selects render only after.
  await page.waitForFunction(() => document
    .querySelector('webllm-runtime-picker')?.shadowRoot
    ?.querySelector('wa-select[label="Model"]'));
  const picker = page.locator('webllm-runtime-picker');
  const pick = async (label, value) => {
    if (value === undefined) return;
    const select = picker.locator(`wa-select[label="${label}"]`);
    await select.click();
    await select.locator(`wa-option[value="${value}"]`).click();
  };
  if (backend !== undefined) await pick('Backend', backend);
  if (model !== undefined) {
    // K2 entries (k2-onnx, k2-onnx-int4, Q4/Q8 files) are grouped
    // under one Model choice; the entry id lives on the Numeric
    // format (precision) select, unless the current backend has a
    // single K2 precision, in which case the select is not rendered
    // and picking the group resolves to that sole entry. Other
    // models are Model options directly.
    const options = await picker.locator('wa-select[label="Model"]')
      .locator('wa-option').evaluateAll(list =>
        list.map(option => option.value));
    const k2Entries = ['k2-onnx', 'k2-onnx-int4',
      '0.9B/1B-Q4_K_M', '0.9B/1B-Q8_0'];
    if (options.includes(model)) await pick('Model', model);
    else if (await picker.locator('wa-select[label="Numeric format"]')
      .count()) await pick('Numeric format', model);
    else if (k2Entries.includes(model)) await pick('Model', 'k2-horizon-0.9b');
    else await pick('Model', model);
  }
}

export async function runtimeValues(page) {
  return page.locator('webllm-runtime-picker').evaluate(el => {
    const byLabel = label => [...el.shadowRoot.querySelectorAll('wa-select')]
      .find(select => select.label === label);
    const dom = {
      // Effective entry id from the selects: the precision select
      // carries it whenever rendered; otherwise the Model value.
      // Single-precision backends show only the group id here.
      model: byLabel('Numeric format')?.value ?? byLabel('Model')?.value,
      backend: byLabel('Backend')?.value,
    };
    // The app persists the effective {model, backend} selection on
    // every picker change; prefer it when it parses, since the DOM
    // cannot distinguish single-precision entries from their group.
    try {
      const saved = JSON.parse(
        localStorage.getItem('k2-horizon-model-v1') ?? 'null');
      if (saved && typeof saved.model === 'string' &&
          typeof saved.backend === 'string') {
        return { model: saved.model, backend: saved.backend };
      }
    } catch {
      // Fall through to the DOM values.
    }
    return dom;
  });
}

export async function runtimeModelDisabled(page) {
  return page.locator('webllm-runtime-picker').evaluate(el => {
    const select = [...el.shadowRoot.querySelectorAll('wa-select')]
      .find(candidate => candidate.label === 'Model');
    return select ? select.disabled : undefined;
  });
}

export async function runtimeModelIds(page) {
  return page.locator('webllm-runtime-picker').evaluate(el => {
    const select = [...el.shadowRoot.querySelectorAll('wa-select')]
      .find(candidate => candidate.label === 'Model');
    return select ? [...select.querySelectorAll('wa-option')]
      .map(option => option.value) : [];
  });
}

export async function closeSettings(page) {
  const dialog = page.getByRole('dialog', {name:'Settings', exact:true});
  if (!(await dialog.isVisible())) return;
  await page.keyboard.press('Escape');
  await page.locator('#settings-dialog').waitFor({state:'hidden'});
  await page.locator('#prepare-feedback-home #prepare-feedback')
    .waitFor({state:'attached'});
}
