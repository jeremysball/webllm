import { join } from 'node:path';
import { browserCapabilityModule } from '../../../omp-cli/module-map.mjs';
import { nativePinnedCallers } from './native-isolation-callers.mjs';

const native = '@oh-my-pi/pi-natives';
const guarded = (...symbols) => ({
  [browserCapabilityModule]: ['requireNativeCapability'], [native]: symbols,
});
const utils = '@oh-my-pi/pi-utils';
const updateDownload = 'parity:native-update-download';
const ca = name => `coding-agent/src/${name}.ts`;
const selections = [
  [ca('async/notify'), {
    functions: ['compileNotifyPattern'], imports: guarded('LineMatcher'),
  }],
  [ca('cli/git-tui/state'), {
    classes: ['GitModel'], imports: guarded('DiffStream', 'DiffSide', 'rasterizeSvg'),
    namespaces: { [`${native}/vcs`]: 'vcs' },
  }],
  [ca('cli/ttsr-cli'), {
    functions: ['astMatches', 'scanAnyAstConditionMatches', 'scanRulePlanMatchesContent'],
    exports: ['scanAnyAstConditionMatches', 'scanRulePlanMatchesContent'],
    imports: guarded('astMatch', 'AstMatchStrictness'),
  }],
  [ca('tools/ast-grep'), {
    functions: ['runMultiTargetAstGrep'], exports: ['runMultiTargetAstGrep'],
    variables: ['DEFAULT_AST_LIMIT'], imports: guarded('astGrep'),
  }],
  [ca('tools/ast-edit'), {
    functions: ['runAstEditOnce', 'runAstEditTargets'], exports: ['runAstEditOnce'],
    imports: guarded('astEdit'),
  }],
  [ca('utils/grammars'), {
    functions: ['ensureGrammar', 'ensureGrammars', 'missingGrammarsNote'],
    imports: { [native]: ['wasmGrammarFor'] },
  }],
  [ca('markit/converters/pdf/index'), {
    classes: ['PdfConverter'], imports: guarded('pdfToMarkdown'),
  }],
  [ca('ui/transcript/figures/svg'), {
    functions: ['rasterizeFigure'], variables: ['PX_PER_ROW', 'MAX_EDGE_PX'],
    imports: guarded('rasterizeSvg'),
  }],
  [ca('tools/browser/readable'), {
    functions: ['normalize', 'toReadableResult'], exports: ['toReadableResult'],
    imports: guarded('renderHtml'),
  }],
  [ca('utils/image-input'), { variables: ['MAX_IMAGE_INPUT_BYTES'] }],
  [ca('utils/terminal-graphics'), {
    classes: ['TerminalGraphicsDecoder'],
    functions: ['decodeSixel', 'latin1Bytes'], exports: ['decodeSixel'],
    variables: [
      'ESC', 'MAX_IMAGE_COUNT', 'MAX_TOTAL_IMAGE_BYTES', 'MAX_BASE64_CHARS', 'MAX_FRAME_CHARS',
      'MAX_FRAME_PARTS', 'MAX_SIXEL_CHARS', 'GRAPHICS_INTRODUCER',
    ],
    imports: guarded('decodeSixelToPngAsync'),
  }],
  ['tui/src/driver/images/store.ts', {
    functions: ['browserSixelEncoder'], exports: ['browserSixelEncoder'],
    imports: guarded('encodeSixelAsync'),
  }],
  ['mnemopi/src/core/mmr.ts', {
    functions: ['mmrRerank', 'jaccardSimilarity'],
    imports: { [native]: ['mmrRerankIndices'] },
  }],
  ['mnemopi/src/core/vector-index.ts', {
    functions: ['searchExactVectorIndex'], imports: guarded('vectorIndexTopK'),
  }],
  ['snapcompact/src/snapcompact.ts', {
    functions: [
      'render', 'renderWithFont', 'fontForText', 'geometry', 'nativeRenderOptions',
      'renderedChars', 'usesWideCells', 'charCells', 'isWideCodePoint',
    ],
    exports: ['renderWithFont'],
    variables: ['DIM_ON', 'DIM_OFF', 'NEWLINE_GLYPH', 'UNRENDERABLE', 'DOC_GUTTER', 'DIM_MARKERS', 'NEWLINES'],
    imports: guarded('renderSnapcompactPng', 'resolveSnapcompactFont'),
  }],
];

export function nativeAlgorithmsCallers(sourceRoot) {
  const source = path => join(sourceRoot, 'packages', path);
  const isEnoent = ['isEnoent', 'isEnoent', source('utils/src/fs-error.ts')];
  const downloader = nativePinnedCallers(sourceRoot, {
    alias: updateDownload,
    selections: [[ca('cli/build-service'), {
      functions: ['downloadBuildFile', 'unlinkIfExists', 'mapFetchError'],
      variables: ['BUILD_DOWNLOAD_TIMEOUT_MS'],
      namespaces: { 'node:fs': 'fs' },
      imports: {
        'node:stream': ['Transform'],
        'node:stream/promises': ['pipeline'],
        [utils]: [isEnoent],
        '../utils/fetch-timeout': ['isTimeoutError', 'isUnsupportedProxyError', 'unsupportedProxyMessage', 'withTimeoutSignal']
          .map(name => [name, name, source(ca('utils/fetch-timeout'))]),
      },
    }]],
  });
  const algorithms = nativePinnedCallers(sourceRoot, {
    alias: 'parity:native-algorithms-callers',
    selections: [...selections, [ca('cli/update-cli'), {
      functions: ['downloadBuild', 'installFromPatch', 'fileDigest', 'unlinkIfExists'],
      exports: ['downloadBuild'],
      namespaces: { 'node:fs': 'fs' },
      defaults: { [`${utils}/chalk`]: ['chalk', source('utils/src/chalk.ts')] },
      imports: {
        ...guarded('applyBinaryPatch'),
        [utils]: [isEnoent, ['formatBytes', 'formatBytes', source('utils/src/format.ts')]],
        './build-service': [['downloadBuildFile', 'downloadBuildFile', updateDownload]],
      },
    }]],
  });
  return {
    name: algorithms.name,
    setup(build) {
      algorithms.setup(build);
      downloader.setup(build);
    },
  };
}
