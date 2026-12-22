import { stageONNXFiles } from './onnx-source.js';
import { commonFilesForInt4, layout, stageInt4 } from './onnx-int4-source.js';

const modelFiles = __ONNX_FILES__;

export async function prepareONNX(run, signal, id, source) {
  const int4 = id === 'k2-onnx-int4';
  run.phase(int4 ? 'Checking saved INT4 files and selected source'
    : 'Checking saved ONNX files and selected source');
  if (!int4) {
    if (!modelFiles.length) throw new Error('FP16 is unavailable in this build. Choose another model.');
    await stageONNXFiles(source, modelFiles, undefined, signal, run);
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
  }, signal);
  const files = Object.keys(layout.weights).length +
    commonFilesForInt4(modelFiles).length;
  run.measure(cacheOnly ? 'Files found in model cache' : 'Model files staged',
    files, 'files');
  run.measure('Model output size', outputBytes, 'bytes');
}
