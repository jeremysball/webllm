export const readingFonts = {
  lexica: 'Lexica Ultralegible',
  system: 'System',
  'ibm-plex-sans': 'IBM Plex Sans',
  'source-sans-3': 'Source Sans 3',
  'atkinson-next': 'Atkinson Hyperlegible Next',
  'public-sans': 'Public Sans 2.001',
  lexend: 'Lexend',
  newsreader: 'Newsreader',
};

export type ReadingFont = keyof typeof readingFonts;

export function isReadingFont(value: unknown): value is ReadingFont {
  return typeof value === 'string' && Object.hasOwn(readingFonts, value);
}

const key = 'webllm-reading-font';

export function readReadingFont(): ReadingFont {
  try {
    const choice = localStorage.getItem(key);
    if (isReadingFont(choice)) return choice;
  } catch {
    // Storage may be blocked in this browser context.
  }
  return 'lexica';
}

export function saveReadingFont(choice: ReadingFont): void {
  try {
    localStorage.setItem(key, choice);
  } catch {
    // The choice still applies to the current page.
  }
}
