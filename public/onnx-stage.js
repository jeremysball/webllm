import { selectedONNXSource, stageONNXFiles } from './onnx-source.js';
import { stageInt4 } from './onnx-int4-source.js';

const modelFiles = __ONNX_FILES__;

export function stageONNX(source, id, onStatus, onProgress, signal) {
  return id === 'k2-onnx-int4' ? stageInt4(source, modelFiles, onStatus, onProgress, signal)
    : stageONNXFiles(source, modelFiles, onProgress, signal);
}

export async function prepareONNX(onStatus, onProgress, signal, id) {
  onStatus('Checking K2 ONNX model files…');
  await stageONNX(selectedONNXSource(), id, onStatus, onProgress, signal);
  onStatus('K2 ONNX model files are ready for offline use.');
}
