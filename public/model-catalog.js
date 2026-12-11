import { pagesInt4 } from './components/pages-int4-profile.ts';

const wasmBackends = ['cpu', 'gpu'];
const contextTokens = 4096;

function gguf(id, name, bytes, repo, revision, file) {
  return {
    id, name, bytes, contextTokens, backends: wasmBackends,
    url: `https://huggingface.co/${repo}/resolve/${revision}/${file}`,
  };
}

const onnx = {
  id: 'k2-onnx', name: 'K2 Horizon 0.9B FP16', bytes: 2158123700,
  contextTokens, backends: ['webnn', 'onnx-cpu'],
};
const k2Small = gguf('0.9B/1B-Q4_K_M', 'K2 Horizon 0.9B Q4', 666184064,
  'IFM/K2-Horizon-0.9B-GGUF', '8055ef2dc1d1577663e03b64f0aaa06ac036d8ef', 'K2-Horizon-1B-Q4_K_M.gguf');

export const models = [
  onnx,
  { id: 'k2-onnx-int4', name: 'K2 Horizon 0.9B INT4 ONNX', bytes: 753487285,
    contextTokens, backends: ['webnn'] },
  k2Small,
  gguf('0.9B/1B-Q8_0', 'K2 Horizon 0.9B Q8', 1148614016,
    'IFM/K2-Horizon-0.9B-GGUF', '8055ef2dc1d1577663e03b64f0aaa06ac036d8ef', 'K2-Horizon-1B-Q8_0.gguf'),
  gguf('3.7B/4B-Q4_K_M', 'K2 Horizon 3.7B Q4', 3156598144,
    'IFM/K2-Horizon-3.7B-GGUF', '839b82cdd4e8b7c824b509172ae0cd1fab56576e', 'K2-Horizon-4B-Q4_K_M.gguf'),
  gguf('7B/7B-Q4_K_M', 'K2 Horizon 7B Q4', 5592217984,
    'IFM/K2-Horizon-7B-GGUF', 'd263b697e5b882110bba9f7213107e8c2368ef34', 'K2-Horizon-7B-Q4_K_M.gguf'),
  gguf('qwen-coder-1.5b', 'Qwen2.5-Coder 1.5B Instruct Q4', 1117320768,
    'Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF', 'f86cb2c1fa58255f8052cc32aeede1b7482d4361', 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf'),
  gguf('llama-3.2-3b', 'Llama 3.2 3B Instruct Q4', 2019377696,
    'bartowski/Llama-3.2-3B-Instruct-GGUF', '5ab33fa94d1d04e903623ae72c95d1696f09f9e8', 'Llama-3.2-3B-Instruct-Q4_K_M.gguf'),
  gguf('qwen3-4b', 'Qwen3 4B Instruct 2507 Q4', 2497281120,
    'unsloth/Qwen3-4B-Instruct-2507-GGUF', 'a06e946bb6b655725eafa393f4a9745d460374c9', 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf'),
].filter(model => model.url || (pagesInt4 && model.id === 'k2-onnx-int4'));

export function selectRuntime({ model, backend } = {}, webnnAvailable, changed) {
  const available = (device) => wasmBackends.includes(device);
  const savedWebNNUnavailable = backend === 'webnn' && !webnnAvailable;
  let selected = savedWebNNUnavailable && !changed ? undefined :
    models.find(({id, backends}) => id === model && backends.some(available));
  const devices = ['cpu', 'gpu'];
  let device = available(backend) && devices.includes(backend) ?
    backend : undefined;
  if (changed === 'backend' && device && !selected?.backends.includes(device)) {
    selected = ['webnn', 'onnx-cpu'].includes(device) ? onnx : k2Small;
  }
  selected ??= device === 'onnx-cpu' || device === 'webnn' ||
    false ? onnx : k2Small;
  if (!selected.backends.includes(device)) {
    device = selected.backends.find(available);
  }
  return { model: selected, backend: device };
}

export function modelSize(bytes) {
  return bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(2)} GB`;
}
