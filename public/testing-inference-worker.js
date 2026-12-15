import {createChatEngine} from './chat-engine.js';
import {runInference} from './testing-inference.js';

// Terminating this dedicated worker also tears down its Wllama children,
// including when cancellation arrives before libllama finishes loading.
self.addEventListener('message',async ({data:{plan,wasm,build,runtimeHash}}) => {
  try {
    const report = await runInference(plan,options => createChatEngine(wasm,options),build,runtimeHash);
    self.postMessage(report);
  } catch {
    self.postMessage({version:1,error:'worker-failed'});
  }
},{once:true});
