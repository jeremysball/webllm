import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve, relative, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--upstream') {
  throw Error('Usage: node scripts/omp-compat/inventory.mjs --upstream PATH > compat/omp/baseline/implementation.json');
}
const upstream = resolve(args[1]);
const manifest = await readFile(join(upstream, 'Cargo.toml'), 'utf8');
if (!manifest.includes('[workspace.package]\nversion = "19.4.11"')) throw Error('Expected pinned OMP 19.4.11 source');

async function files(path) {
  const result = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (['node_modules', 'target', '.git'].includes(entry.name)) continue;
    const full = join(path, entry.name);
    if (entry.isDirectory()) result.push(...await files(full));
    else if (entry.isFile()) result.push(full);
  }
  return result.sort();
}
async function measure(path, base) {
  const bytes = await readFile(path);
  const text = bytes.toString('utf8');
  const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n');
  return { path: relative(base, path), physicalLines: lines.length,
    nonblankLines: lines.filter(line => line.trim()).length,
    sha256: createHash('sha256').update(bytes).digest('hex') };
}
const isCode = path => ['.rs', '.ts', '.tsx', '.mjs', '.cjs', '.js', '.jsx', '.sh', '.html'].includes(extname(path)) && !path.endsWith('.d.ts');
const isFixture = path => /(?:^|\/)(?:test[^/]*|[^/]*\.test\.[^/]+|[^/]*fixture[^/]*|[^/]*probe[^/]*)$/.test(path);
const groups = {
  runtime_preparation_and_transformations: ['scripts/runbun'],
  cli_build_and_substitution: ['scripts/omp-cli', 'scripts/prepare-browser-omp.mjs'],
  rust_and_wasm_build_adapters: ['scripts/omp-native'],
  browser_native_adapters: ['public/components/omp-native'],
  runbun_host_bridge: ['public/components/runbun'],
  runbun_worker_globals: ['scripts/omp-globals'],
  app_integration: ['public/components/omp-session', 'public/components/omp-provider', 'public/components/omp-project.ts'],
  automated_fixtures: ['scripts/omp-native', 'scripts/runbun', 'scripts/omp-globals', 'scripts/probe-browser-omp.mjs',
    'test/omp-session.test.mjs', 'test/omp-snapshot.test.mjs', 'test/runbun-server.test.mjs', 'test/omp-shell-offline.test.mjs'],
};
async function expand(base, paths) {
  const out = [];
  for (const path of paths) {
    const full = join(base, path);
    try { out.push(...await files(full)); }
    catch (error) { if (error.code !== 'ENOTDIR') throw error; out.push(full); }
  }
  return [...new Set(out)].sort();
}
function totals(entries) {
  return { files: entries.length, physicalLines: entries.reduce((n, e) => n + e.physicalLines, 0),
    nonblankLines: entries.reduce((n, e) => n + e.nonblankLines, 0), entries };
}
const byResponsibility = {};
for (const [name, paths] of Object.entries(groups)) {
  const selected = (await expand(root, paths)).filter(path => isCode(path) &&
    (name === 'automated_fixtures' ? isFixture(path) || path.includes('/test/') : !isFixture(path)));
  byResponsibility[name] = totals(await Promise.all(selected.map(path => measure(path, root))));
}
const rustFiles = (await expand(root, ['scripts/omp-native'])).filter(path => path.endsWith('.rs'));
const rustLocal = totals(await Promise.all(rustFiles.map(path => measure(path, root))));
// Unique original upstream Rust source inputs, not generated output or a claim
// that all original lines survive transformations or are linked into WASM.
const upstreamPaths = [
  'crates/natives/src/text.rs', 'crates/natives/src/keys.rs', 'crates/natives/src/mermaid',
  'crates/natives/src/highlight.rs', 'crates/natives/src/utils.rs',
  ...['mod.rs', 'bpe.rs', 'gemini4.rs', 'gemma3.rs', 'gemma4.rs', 'jev.rs',
    'pretoken.rs', 'spm.rs', 'tables.rs', 'claude/mod.rs', 'claude/constants.rs',
    'claude/engine.rs', 'claude/normalize.rs', 'scan/mod.rs', 'scan/cl100k.rs',
    'scan/deepseek.rs', 'scan/kimi.rs', 'scan/o200k.rs', 'scan/qwen.rs']
    .map(path => `crates/natives/src/utok/${path}`),
  'crates/edit/src', 'crates/ast/src/block.rs', 'crates/ast/src/parse_cache.rs',
  'crates/ast/src/summary.rs', 'crates/ast/src/language', 'crates/diff/src/lib.rs',
  'crates/shell/src/approval.rs', 'crates/shell/src/bash/syntax',
  'crates/shell/src/bash/vm/zsh/text.rs', 'crates/shell/src/bash/vm/zsh/wcwidth.rs',
];
const originals = (await expand(upstream, upstreamPaths)).filter(path => path.endsWith('.rs'));
const rustUpstream = totals(await Promise.all(originals.map(path => measure(path, upstream))));
// Watch adjacent source trees so newly added files are visible for classification.
const watched = (await expand(root, ['scripts', 'public/components', 'test'])).filter(isCode);
const scopeWatch = totals(await Promise.all(watched.map(path => measure(path, root))));
const report = {
  schemaVersion: 1,
  upstream: { version: '19.4.11', commit: '466650e50829dfbc461ec28540dc2394d9cabe0f',
    archiveSha256: 'd0841cb554dc64330b754c70528c48ea629a5d3bf884ecf599a31398bd12c546',
    note: 'Caller must supply source extracted from the pinned verified archive; the version check alone does not verify its identity.' },
  methodology: {
    command: 'node scripts/omp-compat/inventory.mjs --upstream <verified-omp-19.4.11-source> > compat/omp/baseline/implementation.json',
    comparison: 'node scripts/omp-compat/inventory.mjs --upstream <verified-omp-19.4.11-source> > /tmp/omp-implementation-after.json && diff -u compat/omp/baseline/implementation.json /tmp/omp-implementation-after.json',
    lines: 'Physical lines include comments and blanks; nonblank lines include comments. Neither is a syntax-aware code-only LOC metric.',
    scope: 'Explicit browser OMP source and selected fixtures only. No generated output, lockfiles, dependencies, binaries, or declaration files. Shared app, server and general terminal files are excluded rather than attributing all their lines to OMP.',
    rust: 'Local Rust counts all handwritten Rust files including build scripts and wrappers; it is not a count of reimplemented algorithm lines. Upstream counts unique original files in the selected input trees, including comments, test modules and potentially unselected files in those trees, before transformations; it is an upper bound on selected original source, not compiled or generated LOC. The figures are not additive or a parity metric.',
    additions: 'scopeWatch inventories all source files under scripts, public/components and test, including files outside current OMP categories. Additions appear in a diff and need manual classification; presence does not imply OMP ownership.',
  },
  byResponsibility,
  scopeWatch,
  rust: { locallyOwned: rustLocal, upstreamOriginalInputs: rustUpstream,
    reuse: ['Upstream text, keys, mermaid, syntax highlighting and tokenizer implementations are copied or transformed by Rust build scripts.',
      'Upstream edit, AST and diff code and shell approval/parser inputs are staged for WASM builds.'],
    localImplementation: ['WASM ABI wrappers, build-time transformations, edit projection/recovery and browser-side native adapters are maintained locally.',
      'Search and shell/browser integration contain local compatibility behavior; file-level counts do not isolate algorithms from glue.'] },
  algorithms: [
    { id: 'terminal-text', classification: 'upstream-rust-with-wrapper', upstream: 'crates/natives/src/text.rs', implementation: 'scripts/omp-native/build.rs; scripts/omp-native/src/lib.rs', functions: ['visible_width_u16', 'slice_with_width_impl', 'truncate_to_width_impl', 'wrap_text_with_ansi_impl', 'extract_segments_impl'], note: 'N-API and string representations are transformed; local ABI marshals UTF-16.' },
    { id: 'terminal-keys', classification: 'upstream-rust-with-wrapper', upstream: 'crates/natives/src/keys.rs', implementation: 'scripts/omp-native/build.rs; scripts/omp-native/src/lib.rs', functions: ['parse_key_inner', 'matches_key_inner', 'matches_kitty_sequence_inner'], note: 'N-API wrappers are removed; local ABI marshals input and output.' },
    { id: 'diff', classification: 'upstream-rust-with-wrapper', upstream: 'crates/diff/src/lib.rs', implementation: 'scripts/omp-native/src/lib.rs; scripts/omp-native/edit/build.rs', functions: ['diff_words_u16', 'diff_lines_u16', 'myers_diff', 'myers_diff_within', 'structured_patch_hunks_u16'], note: 'Local wrapper serializes runs and hunks.' },
    { id: 'mermaid', classification: 'upstream-rust-with-wrapper', upstream: 'crates/natives/src/mermaid', implementation: 'scripts/omp-native/build.rs; scripts/omp-native/src/lib.rs', functions: ['render_mermaid_ascii'], note: 'N-API result types and wrappers are transformed.' },
    { id: 'tokenization', classification: 'upstream-rust-with-wrapper', upstream: 'crates/natives/src/utok', implementation: 'scripts/omp-native/tokenizer/build.rs; scripts/omp-native/tokenizer/src/lib.rs', functions: ['Encoding::count', 'jev::truncate_u16'], note: 'Local bridge supplies input buffers, browser random bytes and ruzstd decoding; upstream tokenizer is staged.' },
    { id: 'highlight', classification: 'upstream-rust-with-wrapper', upstream: 'crates/natives/src/highlight.rs', implementation: 'scripts/omp-native/highlight/build.rs; scripts/omp-native/highlight/src/lib.rs', functions: ['supports_language_impl', 'highlight_chunk', 'find_syntax'], note: 'Local stream state and ABI wrap transformed upstream highlighting.' },
    { id: 'edit', classification: 'upstream-rust-with-wrapper', upstream: 'crates/edit/src; crates/ast/src; crates/diff/src/lib.rs', implementation: 'scripts/omp-native/edit/build.rs; scripts/omp-native/edit/src/lib.rs; scripts/omp-native/edit/src/projection.rs; scripts/omp-native/edit/src/driver.rs', functions: ['Session::preview', 'Session::apply'], note: 'Upstream edit engine is staged with path-policy modifications; local projection and asynchronous write mailbox drive it.' },
    { id: 'shell-approval', classification: 'upstream-rust-with-wrapper', upstream: 'crates/shell/src/approval.rs; crates/shell/src/bash/syntax', implementation: 'scripts/omp-native/shell/build.rs; scripts/omp-native/shell/src/lib.rs', functions: ['analyze_approval', 'repair_heredoc_continuations'], note: 'Locally serialized upstream parser results; browser shell execution is separate.' },
    { id: 'edit-recovery', classification: 'locally-reimplemented-rust', upstream: 'crates/edit/src/path_policy.rs', implementation: 'scripts/omp-native/edit/src/recovery.rs; scripts/omp-native/edit/build.rs', functions: ['RecoveryGlob::new', 'RecoveryGlob::matches', 'recover', 'canonicalize_vfs'], note: 'Local suffix traversal/recovery and lexical VFS canonicalization replace upstream filesystem-specific behavior.' },
    { id: 'search-glob', classification: 'locally-reimplemented-typescript', upstream: 'OMP native search/glob APIs', implementation: 'public/components/omp-native/search.ts', functions: ['normalizePattern', 'ignoreRules', 'ignored', 'walk', 'glob'], note: 'Local traversal, ignore rules and glob normalization delegate matching to Bun.Glob; not upstream Rust.' },
    { id: 'search-grep', classification: 'locally-reimplemented-typescript', upstream: 'OMP native search/grep APIs', implementation: 'public/components/omp-native/search.ts', functions: ['compile', 'blocks', 'scan', 'search', 'hasMatch', 'grep'], note: 'Local JavaScript RegExp translation and scanning; not upstream Rust regex implementation.' },
    { id: 'shell-execution', classification: 'browser-adapter', upstream: 'OMP native shell execution APIs', implementation: 'public/components/omp-native/shell.ts; scripts/omp-native/shell/runbun.ts', functions: ['Shell.run', 'executeShell'], note: 'Orchestrates Run Bun shell; no claim of upstream shell runtime reuse.' },
    { id: 'message-counter', classification: 'local-compatibility-logic', upstream: 'OMP native message token accounting API', implementation: 'public/components/omp-native/tokens.ts', functions: ['MessageCounter'], note: 'Local accounting and caching logic delegates token counting to the upstream Rust tokenizer.' },
  ],
  verification: {
    existingFixtures: ['scripts/omp-native/tokenizer/test.mjs', 'scripts/omp-native/edit/edit.test.mjs',
      'scripts/omp-native/edit/test-runbun.ts', 'scripts/omp-native/search/test/fixture.mjs',
      'scripts/omp-native/search/probe.mjs', 'scripts/runbun/test/probe.mjs',
      'scripts/omp-globals/console.test.mjs', 'scripts/omp-globals/globals.test.mjs',
      'test/omp-session.test.mjs', 'test/omp-snapshot.test.mjs', 'test/runbun-server.test.mjs',
      'test/omp-shell-offline.test.mjs', 'scripts/probe-browser-omp.mjs'],
    limitations: ['Fixture existence is not evidence of an executed pass or complete coverage.',
      'No evidence here of a comprehensive upstream-native versus browser differential gate for every supported export.',
      'Independent approval of capability downgrades and mutation tests for the proposed upgrade guardrails are not established by this inventory.',
      'Real-model and offline acceptance are environment-dependent; this inventory does not execute them.'],
  },
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
