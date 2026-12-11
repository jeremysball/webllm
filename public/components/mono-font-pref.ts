export const monoFamilies = {
  'ibm-plex-mono': 'IBM Plex Mono',
  'jetbrains-mono': 'JetBrains Mono',
  inconsolata: 'Inconsolata',
  'cascadia-mono': 'Cascadia Mono',
};

export type MonoFont = 'system' | keyof typeof monoFamilies;

const key = 'webllm-mono-font';

export function isMonoFont(value: unknown): value is MonoFont {
  return value === 'system' ||
    (typeof value === 'string' && Object.hasOwn(monoFamilies, value));
}

export function readMonoFont(): MonoFont {
  try {
    const choice = localStorage.getItem(key);
    if (isMonoFont(choice)) return choice;
  } catch {
    // Storage may be blocked in this browser context.
  }
  return 'system';
}

export function saveMonoFont(choice: MonoFont): void {
  try {
    localStorage.setItem(key, choice);
  } catch {
    // The choice still applies to the current page.
  }
}
