import {readInt4PackSource} from './int4-pack-preference.js';

export function preparationSource(int4: boolean, mode: string,
  mirror: string): string {
  switch (mode) {
    case 'drive': return 'Google Drive ZIP · local folder import';
    case 'local': return 'Local model folder';
    case 'mirror': return mirror || 'Enter an HTTPS mirror directory';
    case 'convert': return int4 ? 'Hugging Face · 2.16 GB to convert'
      : 'Hugging Face';
    default: {
      if (!int4) return 'Hugging Face';
      const {preference, message} = readInt4PackSource();
      if (!preference) return message;
      return preference.kind === 'https' ? preference.prefix
        : 'GitHub (pinned release)';
    }
  }
}
