export type OffhandFont = 'regular' | 'small-hint';

const key = 'webllm-offhand-font';

export function readOffhandFont(): OffhandFont {
  try {
    if (localStorage.getItem(key) === 'small-hint') return 'small-hint';
  } catch {
    // Storage may be blocked in this browser context.
  }
  return 'regular';
}

export function saveOffhandFont(choice: OffhandFont): void {
  try {
    localStorage.setItem(key, choice);
  } catch {
    // The choice still applies to the current page.
  }
}
