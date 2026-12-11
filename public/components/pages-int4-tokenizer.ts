import type {AssetFilePin} from './asset-source-catalog.js';
import {matchesInt4Hash} from './int4-verification.js';
import {k2CheckpointDirectory} from './pages-int4-profile.js';

// Official files at the checkpoint revision, before tokenizer export.
const inputs = {
  'tokenizer.json': [4948077,
    '7a42bd219df0b747f000ca3e39f8eca9b93e965707e8be0b6603cac56aaad738'],
  'tokenizer_config.json': [49028,
    '0465b8c8c981ba6a2562ab096393551d2cc7cf57228e97ed181142a55b048b4b'],
} as const;

type TokenizerPath = keyof typeof inputs;
const {parse}: {parse(input: string): unknown} = JSON;

function exportedConfig(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const config = parse(new TextDecoder().decode(bytes));
  if (typeof config !== 'object' || config === null ||
      !('bos_token' in config) || !('clean_up_tokenization_spaces' in config) ||
      !('eos_token' in config) || !('pad_token' in config)) {
    throw new Error('The official K2 tokenizer configuration is incomplete.');
  }
  const {
    bos_token, clean_up_tokenization_spaces, eos_token, pad_token,
  } = config;
  const json = JSON.stringify({
    backend: 'tokenizers', bos_token, clean_up_tokenization_spaces, eos_token,
    is_local: true, local_files_only: true, model_max_length: 1e30,
    pad_token, tokenizer_class: 'TokenizersBackend',
  }, null, 2);
  // The exporter writes this large integer without exponential notation.
  return new TextEncoder().encode(json.replace('1e+30,',
    '1000000000000000019884624838656,') + '\n');
}

async function readOfficial(path: TokenizerPath, size: number,
  signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(new URL(path, k2CheckpointDirectory), {
    signal, credentials: 'omit', referrerPolicy: 'no-referrer',
    cache: 'no-store',
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error('Could not read the official K2 tokenizer: ' + path);
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const {done, value} = await reader.read();
      if (done) break;
      if (offset + value.byteLength > size) {
        await reader.cancel();
        throw new Error(path + ' exceeds its pinned input size.');
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== size) throw new Error(path + ' ended early.');
  return bytes;
}

export async function openPagesTokenizer(pin: AssetFilePin,
  signal: AbortSignal): Promise<Response> {
  const {path, bytes, sha256} = pin;
  if (path !== 'tokenizer.json' && path !== 'tokenizer_config.json') {
    throw new Error('Unapproved Pages INT4 tokenizer.');
  }
  const [size, hash] = inputs[path];
  const input = await readOfficial(path, size, signal);
  if (!await matchesInt4Hash(input, hash)) {
    throw new Error('Official K2 tokenizer integrity check failed: ' + path);
  }
  signal.throwIfAborted();
  const output = path === 'tokenizer.json'
    ? input.subarray(0, -1) : exportedConfig(input);
  if (output.byteLength !== bytes || !await matchesInt4Hash(output, sha256)) {
    throw new Error('Exported K2 tokenizer integrity check failed: ' + path);
  }
  signal.throwIfAborted();
  return new Response(output);
}
