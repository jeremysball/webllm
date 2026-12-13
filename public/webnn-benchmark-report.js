const stages = new Set(['Saved files ready','FP16 session initialization','WebNN context and tokenizer','INT4 compiling and preparing KV','INT4 preparing KV','Prefill','Decode','Prefill failed','Decode failed']);
const numeric = ['ms','sessionMs','capacity','promptTokens','requestedSlots','pastTokens','calls','callsWithDevices','cacheReads','hostCacheBytes','deviceCacheBytes','wasmConfiguredThreads','layerRuns',
  'headRuns','sessionRuns','promptBatchSize','layersMs','headMs','ortErrorCode'];
const device = new Set(['cpu','gpu','npu']);
const stableBuild = /^[a-f0-9]{64}$/;
export function createWebNNReport(build, userAgent, preset, backend) {
  const cpu = backend === 'onnx-cpu';
  const int4 = preset === 'k2-onnx-int4';
  const browser = [/\bEdg\/(\d+)/, /\bChrome\/(\d+)/, /\bFirefox\/(\d+)/, /\bVersion\/(\d+)/]
    .map(pattern=>pattern.exec(userAgent)).find(Boolean)?.[0] ?? 'Unknown';
  const runs = [];
  return {
    record({run}){
      if (!stages.has(run?.stage) || runs.length >= 15) return;
      const entry={stage:run.stage};
      for(const key of numeric) if (run[key]===null || Number.isFinite(run[key])) entry[key]=run[key];
      for(const key of ['devices','cacheDevices','placement','physicalDevices']){
        if (Array.isArray(run[key])) entry[key]=[...new Set(run[key].filter(value=>device.has(value)))];
      }
      if (run.failure === 'allocation' || run.failure === 'runtime') {
        entry.failure = run.failure;
      }
      if (run.placementBasis === 'wasm-only-session') {
        entry.placementBasis = 'wasm-only-session';
      }
      if (run.steady && Number.isFinite(run.steady.medianMs) && Number.isFinite(run.steady.samples))
        entry.steady={medianMs:run.steady.medianMs,samples:run.steady.samples};
      runs.push(entry);
    },
    toJSON(result, outcome){
      return {schema:'webllm-webnn-benchmark-v1',build:stableBuild.test(build)?build:'unknown',
        browser,reportOutcome:outcome, model:'K2 Horizon 0.9B '+(int4?'INT4':'FP16'),preset:int4?'k2-onnx-int4':'k2-onnx',runtime:'ONNX Runtime Web 1.31.1',
        requestedDevice:cpu?'cpu':'npu',
        executionProvider:cpu?'wasm':'webnn',
        ...(Number.isInteger(result?.wasmConfiguredThreads) &&
          result.wasmConfiguredThreads>0
          ? {wasmConfiguredThreads:result.wasmConfiguredThreads} : {}),
        ...(typeof result?.crossOriginIsolated === 'boolean'
          ? {crossOriginIsolated:result.crossOriginIsolated} : {}),
        ...(cpu && runs.some(run=>run.placementBasis==='wasm-only-session')
          ? {observedDevice:'cpu',placementBasis:'wasm-only-session'} : {}),
        modelFiles:'existing local cache',runnerCache:result?.runnerCache==='reused'?'reused':result?.runnerCache==='initialized'?'initialized':'unknown',
        input:'fixed synthetic token IDs', promptTokens:32, maxDecodeSteps:8, ...(int4?{requestedSlots:544}:{}), runs:[...runs]};
    }
  };
}
