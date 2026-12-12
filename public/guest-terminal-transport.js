import {captureOMPProject, cpio} from './omp-snapshot.js';
import {packTerminalCoreApplets} from
  './components/terminal-core-applets.ts';
import {createOMPReadBridge} from './terminal-model-bridge.js';

const encoder=new TextEncoder();
const stageBytes=65536;
const bootMarker='TERMINAL_GUEST_READY';
function serialLine(vm, port, handler, fail) {
 const buffer=new Uint8Array(stageBytes); let used=0; const decoder=new TextDecoder('utf-8',{fatal:true});
 vm.add_listener('serial'+port+'-output-byte',b=>{
   try{
     if(b!==10){if(used===buffer.length)throw new Error('Guest model request too large.');buffer[used++]=b;return;}
     const result=decoder.decode(buffer.subarray(0,used));used=0;handler(result);
   }catch(e){fail(e);}
 });
}
// A failed browser startup may never emit emulator-loaded. Don't keep the
// app locked; if it does initialize late, destroy it without starting it.
export async function settleTerminalVM(initialized, destroy, limit = 2000) {
 let timeout;
 const cleanup = Promise.resolve(initialized)
   .then(ready => ready ? destroy() : undefined)
   .catch(() => {});
 try {
  await Promise.race([cleanup, new Promise(resolve => {
   timeout = setTimeout(resolve, limit);
  })]);
 } finally { clearTimeout(timeout); }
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
 directory, getModel, assets, signal, onData, onState=()=>{}, progress=()=>{},
 diagnostics: runtime,
}) {
 if (typeof onData !== 'function') throw new Error('Missing output handler.');
 const local=new AbortController();
 const binding=AbortSignal.any([local.signal,signal]);
 const abort=()=>{void close();}; binding.addEventListener('abort',abort,{once:true});
 const urls=[];
 let vm, initialized, active, pendingClose, bootTimer, rejectBoot, ready=false, closed=false;
 function url(blob) {
  const href=URL.createObjectURL(blob);
  urls.push(href);
  return href;
 }
 function close(reason) {
  if(pendingClose) return pendingClose;
  closed=true;
  binding.removeEventListener('abort',abort);
  local.abort(reason??new DOMException('Guest stopped','AbortError'));
  clearTimeout(bootTimer);
  rejectBoot?.(binding.reason);
  pendingClose=(async()=>{
   try {
    await settleTerminalVM(initialized, () => vm.destroy());
   } finally {
    for(const href of urls) URL.revokeObjectURL(href);
    urls.length=0;
    await Promise.resolve(active).catch(()=>{});
    onState({phase:reason?'error':'closed',message:reason?.message});
   }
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
  const [applets, packed] = await Promise.all([
    packTerminalCoreApplets(cpio),
    new Response(snapshot.archive.stream()
      .pipeThrough(new CompressionStream('gzip'))).blob(),
  ]);
  binding.throwIfAborted();
  const moduleUrl=url(new Blob([assets.libv86],{type:'text/javascript'}));
  const {V86}=await import(moduleUrl);
  binding.throwIfAborted();
  const wasmUrl=url(assets.wasm.slice(0,assets.wasm.size,'application/wasm'));
  const initrd=url(new Blob([
    assets.baseInitrd, assets.terminalInitrd, applets, packed,
  ]));
  onState({phase:'booting',message:'Starting Linux…'});
  const respond = terminalResponder(getModel, snapshot.allowedPaths,
   {signal: binding, progress, diagnostics: runtime},
   bytes => vm.serial_send_bytes(1, bytes));
  const decoder=new TextDecoder(); let prelude='', diagnostics='';
  await new Promise((resolve,reject)=>{
    rejectBoot=reject;
    bootTimer=setTimeout(()=>reject(new Error('Linux did not start after 2½ minutes. Start the terminal again.')),150000);
    const bios=url(assets.bios), vgaBios=url(assets.vgaBios), kernel=url(assets.kernel);
    vm=new V86({wasm_path:wasmUrl,bios:{url:bios},vga_bios:{url:vgaBios},bzimage:{url:kernel},initrd:{url:initrd},memory_size:1536*1024**2,
      cmdline:'console=ttyS0,115200 rdinit=/omp-init rootfstype=ramfs nokaslr random.trust_cpu=on tsc=reliable noapic',disable_network:true,disable_keyboard:true,disable_mouse:true,disable_speaker:true,uart1:true,uart2:true});
    // v86 cannot destroy its core until initialization has created it.
    initialized=new Promise(settle=>{
      vm.add_listener('emulator-loaded',()=>{
        settle(true);
        if(!closed) void vm.run().catch(reject);
      });
      vm.add_listener('download-error',()=>{
        settle(false);
        reject(new Error('Could not read the installed Linux files.'));
      });
    });
    vm.add_listener('serial0-output-byte',b=>{
      diagnostics=(diagnostics+String.fromCharCode(b)).slice(-128);
      if(!ready&&/Kernel panic|OMP_FAIL/.test(diagnostics))reject(new Error('The isolated 64-bit guest could not start.'));
    });
    vm.add_listener('serial2-output-byte',b=>{
      const decoded=decoder.decode(Uint8Array.of(b),{stream:true});
      if(!decoded)return;
      if(!ready){
        prelude=(prelude+decoded).slice(-128);
        if(prelude.endsWith(bootMarker+'\r\n')||prelude.endsWith(bootMarker+'\n')){
          ready=true;clearTimeout(bootTimer);rejectBoot=undefined;resolve();
        }
      }else onData(decoded);
    });
    serialLine(vm,1,wire=>{
      if(active||!wire.startsWith('OMP_REQUEST '))throw new Error('Unexpected guest model request.');
      const req=JSON.parse(wire.slice(12));
      if(req.model!=='k2')throw new Error('Only this browser’s K2 model is available.');
      active=respond(req);
      void active.then(()=>{active=undefined;},e=>{active=undefined;if(!closed)void close(e);});
    },e=>{if(!closed)void close(e);});
  });
  onState({phase:'ready',message:'Linux is ready.'});
  return {
   write(input){
    if(closed||typeof input!=='string')return;
    const bytes=encoder.encode(input);
    if(bytes.length>stageBytes)throw new Error('Terminal paste too large.');
    vm.serial_send_bytes(2,bytes);
   },
   resize(){},
   close,
  };
 }catch(error){await close(error);throw error;}
}
