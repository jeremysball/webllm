const fontFiles = (root, files) => files.map(([file, type]) =>
  [root + file, ['vendor/' + root + file, type]]);
const plain = 'text/plain; charset=utf-8';
const oflFonts = (directory, faces) => fontFiles(`fonts/${directory}/`, [
  ...faces.map(face => [`${face}.woff2`, 'font/woff2']),
  ['OFL.txt', plain],
]);

export const readingFontFiles = [
  ...fontFiles('fonts/nerd-symbols-3.4.0/', [
    ['SymbolsNerdFontMono-Regular.woff2', 'font/woff2'],
    ['LICENSE.txt', plain],
  ]),
  ...oflFonts('lexica-1.0', ['Regular', 'Bold', 'Italic', 'BoldItalic']
    .map(face => 'LexicaUltralegible-' + face)),
  // Unmodified assets from the USWDS public-sans-v2.001.zip release.
  ...fontFiles('fonts/public-sans-2.001/', [
    ...['Regular', 'Bold', 'Italic', 'BoldItalic'].map(face =>
      [`PublicSans-${face}.woff2`, 'font/woff2']),
    ['OFL.txt', plain],
  ]),
  ...fontFiles('fonts/offhand-small-hint/', [
    ['OffhandSmallHint-Regular.woff2', 'font/woff2'],
    ['Latin-Modern-license.txt', plain],
    ['Offhand-notice.txt', plain],
    ['PROVENANCE.txt', plain],
  ]),
  ...oflFonts('ibm-plex-sans-1.3.6',
    ['Regular', 'Bold', 'Italic', 'BoldItalic']
      .map(face => `IBMPlexSans-${face}-Latin1`)),
  ...oflFonts('source-sans-3-3.052R', ['SourceSans3-Regular.ttf']),
  ...oflFonts('atkinson-next-7925f50', ['AtkinsonHyperlegibleNext-Regular']),
  ...oflFonts('ibm-plex-mono-2.5.0', ['IBMPlexMono-Regular', 'IBMPlexMono-Bold']),
  ...oflFonts('jetbrains-mono-2.304', ['JetBrainsMono-Regular', 'JetBrainsMono-Bold']),
  ...fontFiles('fonts/', [['PROVENANCE.txt', plain]]),
];

export const offhandFontFiles = fontFiles('fonts/offhand/', [
  ['Offhand-Regular.woff2', 'font/woff2'],
  ['GUST-FONT-LICENSE.txt', plain],
]);

export const optionalFontFiles = [
  ...oflFonts('lexend-e2332cf', ['Lexend-Variable']),
  ...oflFonts('newsreader-8f0bd92',
    ['Newsreader-Variable', 'Newsreader-Italic-Variable']),
  ...oflFonts('inconsolata-0b58fb3', ['Inconsolata-Variable']),
  ...oflFonts('cascadia-mono-2407.24', ['CascadiaMono']),
];

export const shellFiles = [
  ...['manifest.webmanifest', 'icon-192.png', 'icon-512.png']
    .map(path => [path, 'public/' + path]),
  ...[...readingFontFiles, ...offhandFontFiles].map(([path, [source]]) => [path, source]),
];
