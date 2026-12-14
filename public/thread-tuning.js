import { Wllama } from '@wllama/wllama';
import {noteAppConsole} from './components/app-console.ts';

const count = Math.max(1, navigator.hardwareConcurrency || 1);
const available = crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined';
const limit = available ? count : 1;
const panel = document.querySelector('#thread-panel');
const picker = document.querySelector('#thread-count');
const note = document.querySelector('#thread-note');
const again = document.querySelector('#thread-bench');
let current;
let busy = false;
const memory = new Map();
const key = entry => ['tabrun.threads.1',entry.url,count,limit,
  entry.contextTokens,navigator.userAgent].join('|');
function read(entry) {
  const id = key(entry);
  try { return memory.get(id) || JSON.parse(localStorage.getItem(id)) || {}; }
  catch { return {}; }
}
function save(entry, prefs) {
  memory.set(key(entry), prefs);
  try { localStorage.setItem(key(entry), JSON.stringify(prefs)); }
  catch { /* session only */ }
}
function valid(n) { return Number.isInteger(n) && n > 0 && n <= limit; }
export function cpuOptions(entry) {
  const prefs = read(entry);
  const n = prefs.manual || prefs.best;
  return valid(n) ? {n_threads:n} : {};
}
for (let i=1;i<=limit;i++) picker.add(new Option(String(i),String(i)));
export function showThreads(entry,device) {
  panel.hidden = device !== 'cpu';
  if (panel.hidden) return;
  current = entry;
  const prefs = read(entry);
  picker.value = valid(prefs.manual) ? String(prefs.manual) : '0';
  again.disabled = limit === 1 || busy;
  note.textContent = !available ? 'Single thread · browser isolation unavailable'
    : prefs.manual ? prefs.manual+' selected'
    : prefs.best ? 'Auto · '+prefs.best+' threads · '+prefs.rate+' tok/s'
    : 'Auto · '+Math.max(1,Math.floor(limit/2))+' threads until tested';
  document.querySelector('#thread-results').textContent =
    prefs.results?.map(r=>r.n+' threads · '+r.rate+' tok/s').join('  /  ') || '';
}
export function threadBusy(value) {
  busy=value;
  picker.disabled=value;
  again.disabled=value || limit===1;
}
picker.onchange=()=>{
  save(current,{...read(current),manual:Number(picker.value)});
  showThreads(current,'cpu');
};
again.onclick=()=>{
  save(current,{manual:0});
  showThreads(current,'cpu');
  document.querySelector('#prepare-model').click();
};
export async function tuneCPU(entry,signal,options) {
  if (limit<2 || read(entry).manual || read(entry).best) return;
  signal.addEventListener('abort',()=>{
    if(current===entry) showThreads(entry,'cpu');
  },{once:true});
  const half=Math.min(24,Math.max(1,Math.floor(count/2)));
  const candidates=[...new Set([half,Math.max(1,Math.floor(half/2)),
    Math.min(count,24,Math.ceil(half*1.5)),Math.min(count,24)])];
  const results=[];
  for (const n of candidates) {
    signal.throwIfAborted();
    note.textContent='Testing '+n+' threads…';
    const test=new Wllama({default:new URL('./runtime/wasm/wllama.wasm',document.baseURI).href});
    try {
      const cached=(await test.modelManager.getModels()).find(
        m=>m.url===entry.url && m.size===entry.bytes && m.validate()==='valid');
      if (!cached) break;
      await test.loadModel(cached,{...options,n_threads:n,n_gpu_layers:0});
      signal.throwIfAborted();
      const actual=test.getNumThreads();
      if (actual!==n) continue;
      let timings;
      await test.createChatCompletion({
        messages:[{role:'user',content:'Count from 1 to 100, one number per line.'}],
        seed:42,temp:0,max_tokens:24,stream:true,return_progress:true,
        timings_per_token:true,abortSignal:signal,
        onData(chunk){if(chunk.timings?.predicted_n) timings=chunk.timings;}
      });
      const speed=timings?.predicted_per_second;
      if (timings?.predicted_n>=8 && Number.isFinite(speed) && speed>0)
        results.push({n,rate:Number(speed.toFixed(2))});
    } catch (err) {
      if (signal.aborted) throw err;
      console.warn('Thread benchmark failed',n,err?.message);
      noteAppConsole('thread-benchmark');
    } finally {await test.exit().catch(()=>{});}
  }
  signal.throwIfAborted();
  if (results.length>1) {
    const winner=results.sort((a,b)=>b.rate-a.rate)[0];
    save(entry,{best:winner.n,rate:winner.rate,results});
    if (current===entry) showThreads(entry,'cpu');
  } else note.textContent='Auto · test incomplete, using runtime default';
}
