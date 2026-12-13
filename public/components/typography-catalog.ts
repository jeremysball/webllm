export interface FontFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly weight: string;
  readonly style: 'normal' | 'italic';
}

export interface OptionalFont {
  readonly family: string;
  readonly files: readonly FontFile[];
}

export const optionalFonts = {
  lexend: {
    family: 'Lexend',
    files: [{
      path: 'fonts/lexend-e2332cf/Lexend-Variable.woff2',
      bytes: 71760,
      sha256:
        '24ef5c4830b32e9b4291d05c89759497de6203bfcbbbf960ce078d6e99a3f945',
      weight: '100 900',
      style: 'normal',
    }],
  },
  newsreader: {
    family: 'Newsreader',
    files: [{
      path: 'fonts/newsreader-8f0bd92/Newsreader-Variable.woff2',
      bytes: 215036,
      sha256:
        '42ba76a42d3ae6df9abb083dcc221fa667b846d48cb87a9c13205e4a4981211a',
      weight: '200 800',
      style: 'normal',
    }, {
      path: 'fonts/newsreader-8f0bd92/Newsreader-Italic-Variable.woff2',
      bytes: 239276,
      sha256:
        '043691d07cbb37b8b17510ef9fba14d93b0ff46abcdbe98df47d9151d8e5ab3c',
      weight: '200 800',
      style: 'italic',
    }],
  },
  inconsolata: {
    family: 'Inconsolata',
    files: [{
      path: 'fonts/inconsolata-0b58fb3/Inconsolata-Variable.woff2',
      bytes: 151708,
      sha256:
        'f6620bd94912d9cbb8ebd4fcf4fcd354faef39f95c3cea98b7acdaa771ce0bd9',
      weight: '200 900',
      style: 'normal',
    }],
  },
  'cascadia-mono': {
    family: 'Cascadia Mono',
    files: [{
      path: 'fonts/cascadia-mono-2407.24/CascadiaMono.woff2',
      bytes: 210484,
      sha256:
        '7d4986a68fbbd674c90cdd8cd5d4a28c698640d3472572b006d2978006049799',
      weight: '200 700',
      style: 'normal',
    }],
  },
} satisfies Record<string, OptionalFont>;

function isOptionalKey(value: string): value is keyof typeof optionalFonts {
  return Object.hasOwn(optionalFonts, value);
}

export function optionalFont(value: string): OptionalFont | undefined {
  if (isOptionalKey(value)) return optionalFonts[value];
}
