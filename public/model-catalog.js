const wasmBackends = ['cpu', 'gpu'];
const contextTokens = 4096;

function gguf(id, name, bytes, repo, revision, file, thinking,
  defaultTemplateKwargs, artifactSha256, templateSha256, quantization) {
  const entry = {
    id, name, bytes, contextTokens, backends: wasmBackends,
    url: `https://huggingface.co/${repo}/resolve/${revision}/${file}`,
  };
  if (thinking) entry.thinking = thinking;
  if (defaultTemplateKwargs) {
    entry.defaultTemplateKwargs = defaultTemplateKwargs;
  }
  if (artifactSha256) {
    entry.artifactSha256 = artifactSha256;
    entry.xet = { repo, revision, file, sha256: artifactSha256 };
  }
  if (templateSha256) entry.templateSha256 = templateSha256;
  if (quantization) entry.quantization = quantization;
  return entry;
}

// K2 Horizon 0.9B GGUF at revision 8055ef2dc1d1577663e03b64f0aaa06ac036d8ef:
// the embedded chat template's generation-prompt branch closes an empty
// think block when enable_thinking is false and opens one at
// reasoning_effort high, and the publisher card instructs passing
// reasoning_effort high via chat_template_kwargs on every request. No
// other catalog entry has an inspected on/off thinking contract.
const k2Thinking = {
  on: { enable_thinking: true, reasoning_effort: 'high' },
  off: { enable_thinking: false },
};

// Unsupported K2 entries keep the load-time reasoning_effort low default
// they had before per-request thinking existed. No publisher guidance or
// generation evidence at these revisions supports changing that default
// or exposing on/off modes, so the prior behavior is preserved through
// this explicit metadata rather than a name check.
const k2LegacyLow = { reasoning_effort: 'low' };

const onnx = {
  id: 'k2-onnx', name: 'K2 Horizon 0.9B FP16', bytes: 2158123700,
  contextTokens, backends: ['webnn', 'onnx-cpu'],
};
// Artifact and template SHA-256 values below were read from the pinned
// Hugging Face revisions (file LFS hashes and GGUF chat_template).
const k2Small = gguf('0.9B/1B-Q4_K_M', 'K2 Horizon 0.9B Q4', 666184064,
  'IFM/K2-Horizon-0.9B-GGUF', '8055ef2dc1d1577663e03b64f0aaa06ac036d8ef', 'K2-Horizon-1B-Q4_K_M.gguf', k2Thinking, undefined,
  '78bff592aeba235c767c93a0bda5870d5a4a8dca21c2a2d502930dd3078c79f2',
  'f6e3cd6dbf0f95016fff531f41f921dee541025733c14580a881cf5a5f9fa750', 'Q4_K_M');

export const models = [
  onnx,
  { id: 'k2-onnx-int4', name: 'K2 Horizon 0.9B INT4 ONNX', bytes: 753487285,
    contextTokens, backends: ['webnn'] },
  k2Small,
  gguf('0.9B/1B-Q8_0', 'K2 Horizon 0.9B Q8', 1148614016,
    'IFM/K2-Horizon-0.9B-GGUF', '8055ef2dc1d1577663e03b64f0aaa06ac036d8ef', 'K2-Horizon-1B-Q8_0.gguf', k2Thinking, undefined,
    '741fb9ad263956c003883cb7caddeb14b4dfb9b4b67b5414ad12967e965dd547',
    'f6e3cd6dbf0f95016fff531f41f921dee541025733c14580a881cf5a5f9fa750', 'Q8_0'),
  gguf('3.7B/4B-Q4_K_M', 'K2 Horizon 3.7B Q4', 3156598144,
    'IFM/K2-Horizon-3.7B-GGUF', '839b82cdd4e8b7c824b509172ae0cd1fab56576e', 'K2-Horizon-4B-Q4_K_M.gguf', undefined, k2LegacyLow,
    '07773aed93890d4f5d08b421430000d5c8d73cefc74fbdc32e67d820f23207b2'),
  gguf('7B/7B-Q4_K_M', 'K2 Horizon 7B Q4', 5592217984,
    'IFM/K2-Horizon-7B-GGUF', 'd263b697e5b882110bba9f7213107e8c2368ef34', 'K2-Horizon-7B-Q4_K_M.gguf', undefined, k2LegacyLow,
    'eb89c15a0ae9712be2ee462bf43802de14200f20f93b73da6eb68c2ebdd28e4e'),
  gguf('qwen-coder-1.5b', 'Qwen2.5-Coder 1.5B Instruct Q4', 1117320768,
    'Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF', 'f86cb2c1fa58255f8052cc32aeede1b7482d4361', 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf', undefined, undefined,
    'cc324af070c2ecbfd324a30884d2f951a7ff756aba85cb811a6ec436933bb046',
    'd5495a1e5db0611132a97e46a65dbb64a642a499421228b9c8b93229097fa9a4', 'Q4_K_M'),
  gguf('llama-3.2-3b', 'Llama 3.2 3B Instruct Q4', 2019377696,
    'bartowski/Llama-3.2-3B-Instruct-GGUF', '5ab33fa94d1d04e903623ae72c95d1696f09f9e8', 'Llama-3.2-3B-Instruct-Q4_K_M.gguf', undefined, undefined,
    '6c1a2b41161032677be168d354123594c0e6e67d2b9227c84f296ad037c728ff',
    '5816fce10444e03c2e9ee1ef8a4a1ea61ae7e69e438613f3b17b69d0426223a4', 'Q4_K_M'),
  gguf('qwen3-4b', 'Qwen3 4B Instruct 2507 Q4', 2497281120,
    'unsloth/Qwen3-4B-Instruct-2507-GGUF', 'a06e946bb6b655725eafa393f4a9745d460374c9', 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf', undefined, undefined,
    '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597',
    'c979e0e71a3e21b8f208e6ab120d5cb29327885f29d2a8b18fda67a723798e18', 'Q4_K_M'),
];

export function modelSize(bytes) {
  return bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(2)} GB`;
}
