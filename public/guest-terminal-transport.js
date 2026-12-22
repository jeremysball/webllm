import {captureOMPProject, cpio} from './omp-snapshot.js';
import {createOMPReadBridge} from './terminal-model-bridge.js';

const encoder=new TextEncoder();
const stageBytes=65536;
const bootMarker='TERMINAL_GUEST_READY';

async function terminalLayer(layer) {
 const raw = new Uint8Array(await new Response(
   layer.stream().pipeThrough(new DecompressionStream('gzip')),
 ).arrayBuffer());
 // Preserve the pinned init script, including its read-only bind mount.
 // Change only its last exec, retaining the exact newc member length.
 const script = raw.subarray(120, 120 + 1519);
 const original = 'exec /staging/terminal\n';
 if (!new TextDecoder().decode(script).endsWith(original)) {
   throw new Error('Incompatible Terminal launcher.');
 }
 script.set(encoder.encode('exec /staging/launch  \n'), script.length - original.length);
 const helper = Uint8Array.from(atob(__TERMINAL_LOADER__), c => c.charCodeAt(0));
 return new Blob([raw, cpio([
   {name:'staging/launch', mode:0o100755, data:helper},
   {name:'staging/omp', mode:0o120777, data:encoder.encode('/opt/omp')},
 ])]);
}

// One fixed sentence per failure. Never pass through exception text, prompts
// or paths, and never fabricate tool calls.
const failureReplies = {
 MissingEngine: 'OMP error: no browser K2 model is loaded. Prepare K2 Q4 ' +
  'under Optional OMP model, then retry. No model answer was returned.',
 RequestFailed: 'OMP error: the browser K2 request failed or was rejected. ' +
  'No model answer was returned.',
 ResponseTooLarge: 'OMP error: the K2 response was too large to deliver to ' +
  'the terminal. No model answer was returned.',
};

function failureBytes(failure) {
 const content = failureReplies[failure] ?? failureReplies.RequestFailed;
 const chunks = [
  {delta: {role: 'assistant', content}, finish_reason: null},
  {delta: {}, finish_reason: 'stop'},
 ].map(choice => ({
  id: 'omp-error', object: 'chat.completion.chunk', created: 0, model: 'k2',
  choices: [{index: 0, ...choice}],
 }));
 return encoder.encode(chunks.map(chunk =>
  `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n');
}

// Lets the diagnostics see when the bridge hands a request to the model.
function observedModel(model, recorder) {
 if (!recorder) return model;
 return {createChatCompletion: async (...args) => {
  recorder.inferenceStarted();
  try { return await model.createChatCompletion(...args); }
  finally { recorder.inferenceFinished(); }
 }};
}

// The bundled guest reads a byte count followed by OpenAI SSE, including
// for diagnostics. A missing engine, a failed request and an oversize
// response get different sentences and different sanitized classes.
export function terminalResponder(getModel, paths, options, send) {
 let previous, bridge;
 const recorder = options.diagnostics;
 return async req => {
  let bytes, failure, began = false;
  try {
   const model = getModel?.();
   if (model || !recorder?.preparationActive) {
    recorder?.beginRequest();
    began = true;
   }
   if (!model) failure = 'MissingEngine';
   else {
    if (previous !== model || !bridge) {
     bridge = createOMPReadBridge(observedModel(model, recorder), paths,
      options);
     previous = model;
    }
    bytes = await bridge(req);
    if (bytes.length > stageBytes) failure = 'ResponseTooLarge';
   }
  } catch {
   if (!began) recorder?.beginRequest();
   failure = options.signal.aborted ? 'AbortError' : 'RequestFailed';
  }
  if (failure) {
   bridge = undefined;
   if (failure !== 'MissingEngine' || !recorder?.preparationActive) {
    recorder?.failWith(failure);
   }
   bytes = failureBytes(failure);
  }
  options.signal.throwIfAborted();
  send(encoder.encode(bytes.length + '\n'));
  send(bytes);
  if (!failure) recorder?.delivered();
 };
}

export async function openGuestTerminal({
 directory, getModel, assets, signal, onData, onState=()=>{},
 onBoot=()=>{}, progress=()=>{}, diagnostics,
}) {
 if (typeof onData !== 'function') throw new Error('Missing output handler.');
 const local=new AbortController();
 const binding=AbortSignal.any([local.signal,signal]);
 const abort=()=>{void close();}; binding.addEventListener('abort',abort,{once:true});
 const urls=[];
 let worker, active, pendingClose, bootTimer, rejectBoot, ready=false, closed=false;
 function output(text) {
   if (closed) return;
   if (ready) return onData(text);
   prelude += text;
   const match = /TERMINAL_GUEST_READY\r?\n/.exec(prelude);
   if (!match) {
     prelude = prelude.slice(-bootMarker.length - 1);
     return;
   }
   ready = true;
   clearTimeout(bootTimer);
   const rest = prelude.slice(match.index + match[0].length);
   prelude = '';
   if (rest) onData(rest);
   resolveBoot();
 }
 let resolveBoot, prelude = '', bootBytes = 0;
 function url(blob) {
  const href=URL.createObjectURL(blob);
  urls.push(href);
  return href;
 }
 function close(reason) {
  if(pendingClose) return pendingClose;
  closed=true;
  worker?.terminate();
  binding.removeEventListener('abort',abort);
  local.abort(reason??new DOMException('Guest stopped','AbortError'));
  clearTimeout(bootTimer);
  rejectBoot?.(binding.reason);
  pendingClose=(async()=>{
    for(const href of urls) URL.revokeObjectURL(href);
    urls.length=0;
    await Promise.resolve(active).catch(()=>{});
    onState({phase:reason?'error':'closed',message:reason?.message});
  })();
  return pendingClose;
 }
 try{
  binding.throwIfAborted();
  onState({phase:'booting',message:'Copying eligible project files…'});
  const snapshot = await captureOMPProject(
    directory, 'Guest terminal snapshot', binding, { allowUnselected: true },
  );
  progress({kind:'phase',label:'Read-only project staged',value:{files:snapshot.allowedPaths.size,bytes:snapshot.copied,skipped:snapshot.skipped}});
  const packed=await new Response(snapshot.archive.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  binding.throwIfAborted();
  const moduleUrl=url(new Blob([assets.libv86],{type:'text/javascript'}));
  const layer = await terminalLayer(assets.terminalInitrd);
  binding.throwIfAborted();
  const initrd=url(new Blob([assets.baseInitrd,layer,packed]));
  onState({phase:'booting',message:'Starting Linux…'});
  const send = (port, bytes) => worker.postMessage({port, bytes}, [bytes.buffer]);
  const respond = terminalResponder(getModel, snapshot.allowedPaths,
   {signal: binding, progress, diagnostics}, bytes => send(1, bytes));
  const source = new Blob([
    `import {V86} from ${JSON.stringify(moduleUrl)};\n`, __TERMINAL_WORKER__,
  ], {type:'text/javascript'});
  worker = new Worker(url(source), {type:'module'});
  await new Promise((resolve,reject)=>{
    resolveBoot = resolve;
    rejectBoot=reject;
    bootTimer=setTimeout(()=>reject(new Error('Linux did not start after 2½ minutes. Start the terminal again.')),150000);
    const fail = () => {
      if (!closed) void close(new Error('Linux terminal runtime failed.'));
    };
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = ({data}) => {
      if (closed) return;
      if (data.type === 'boot') {
        if (typeof data.text === 'string' && bootBytes < 262144) {
          bootBytes += data.text.length;
          onBoot(data.text);
        }
        return;
      }
      if (data.type === 'output') return output(data.text);
      if (data.type !== 'model' || active ||
          !data.wire.startsWith('OMP_REQUEST ')) return fail();
      let req;
      try { req = JSON.parse(data.wire.slice(12)); }
      catch { return fail(); }
      if (req?.model !== 'k2') return fail();
      active = respond(req);
      void active.then(() => { active = undefined; }, fail);
    };
    worker.postMessage({
      wasmModule: assets.wasmModule, omp: assets.omp, initrd,
      bios: url(assets.bios), vgaBios: url(assets.vgaBios),
      kernel: url(assets.kernel),
    });
  });
  onState({phase:'ready',message:'Linux is ready.'});
  return {
   write(input){
    if(closed||typeof input!=='string')return;
    const bytes=encoder.encode(input);
    if(bytes.length>stageBytes)throw new Error('Terminal paste too large.');
    send(2, bytes);
   },
   resize(){},
   close,
  };
 }catch(error){await close(error);throw error;}
}
