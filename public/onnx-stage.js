import { readInt4PackSource } from './components/int4-pack-preference.ts';
import {
  selectedONNXSource, stageONNXFiles, usesPackedInt4,
} from './onnx-source.js';
import {
  commonFilesForInt4, layout, stageInt4,
} from './onnx-int4-source.js';

const modelFiles = __ONNX_FILES__;

export function stageONNX(source, id, onStatus, onProgress, signal, note) {
  return id === 'k2-onnx-int4' ? stageInt4(source, modelFiles, onStatus, onProgress, signal, note)
    : stageONNXFiles(source, modelFiles, onProgress, signal, undefined, note);
}

export async function prepareONNX(run, signal, id, note) {
  note?.('cache-check');
  const int4 = id === 'k2-onnx-int4';
  run.phase(int4 ? 'Checking saved INT4 files and selected source'
    : 'Checking saved ONNX files and selected source');
  const source = selectedONNXSource();
  if (int4 && usesPackedInt4(source)) {
    const {preference, message} = readInt4PackSource();
    if (!preference) throw new Error(message);
    if (preference.kind === 'https') source.packedMirror = preference.prefix;
  }
  if (!int4) {
    await stageONNXFiles(source, modelFiles, undefined, signal, run, note);
    return;
  }

  // This progress is in staged INT4 output units; conversion can scale
  // raw input bytes and both paths can include already saved files.
  let outputBytes;
  let cacheOnly = false;
  await stageInt4(source, modelFiles, message => {
    const tensor = 'Preparing INT4 · ';
    if (message.startsWith(tensor)) {
      run.phase('Preparing and checking INT4 tensors', message.slice(tensor.length));
    } else {
      run.phase('Downloading and verifying prepacked INT4 files');
    }
  }, ({ total, action }) => {
    const first = outputBytes === undefined;
    outputBytes = total;
    if (action === 'Using saved INT4 model') {
      cacheOnly = true;
      run.from('Complete INT4 model found in the browser cache');
    } else if (action) {
      run.from('Network source manifests checked · saved files may be reused');
      run.phase('Downloading and verifying prepacked INT4 files');
    } else if (first) {
      run.phase('Staging shared INT4 model files');
    }
  }, signal, note);
  const files = Object.keys(layout.weights).length +
    commonFilesForInt4(modelFiles).length;
  run.measure(cacheOnly ? 'Files found in model cache' : 'Model files staged',
    files, 'files');
  run.measure('Model output size', outputBytes, 'bytes');
}
