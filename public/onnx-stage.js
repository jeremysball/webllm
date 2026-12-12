import { pagesInt4 } from './components/pages-int4-profile.ts';
import { runtimeCapabilities } from './components/runtime-picker-options.ts';
import { stageONNXFiles } from './onnx-source.js';
import { layout, pagesCommonInt4Files, stageInt4 } from './onnx-int4-source.js';

export const modelFiles = pagesCommonInt4Files ?? __ONNX_FILES__;

export async function prepareONNX(run, signal, id, source) {
  const int4 = id === 'k2-onnx-int4';
  if (pagesInt4 && (!int4 || !runtimeCapabilities(navigator).webnn))
    throw new Error('Pages INT4 needs the WebNN API and Float16Array in a secure context.');
  run.phase(int4 ? 'Checking saved INT4 files and selected source'
    : 'Checking saved ONNX files and selected source');
  if (!int4) {
    await stageONNXFiles(source, modelFiles, undefined, signal, run);
    return;
  }

  // This progress is in staged INT4 output units; conversion can scale
  // raw input bytes and both paths can include already saved files.
  let outputBytes;
  let cacheOnly = false;
  const stage = () => stageInt4(source, modelFiles, message => {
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
  if (pagesInt4) {
    if (!navigator.locks?.request)
      throw new Error('Preparing Pages INT4 requires browser Web Locks.');
    await navigator.locks.request(source.id, { mode: 'exclusive', signal },
      stage);
  } else {
    await stage();
  }
  let files = Object.keys(layout.weights).length;
  for (const { path } of modelFiles) {
    if (path !== 'model.onnx' && !Object.hasOwn(layout.weights, path)) files++;
  }
  run.measure(cacheOnly ? 'Files found in model cache' : 'Model files staged',
    files, 'files');
  run.measure('Model output size', outputBytes, 'bytes');
}
