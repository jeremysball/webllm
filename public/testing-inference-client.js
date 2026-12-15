export async function runInferenceInWorker(plan,signal,wasm) {
  signal.throwIfAborted();
  const worker = new Worker(new URL(__TEST_INFERENCE_WORKER_URL__,document.baseURI),{type:'module'});
  const longTasks = PerformanceObserver.supportedEntryTypes?.includes('longtask') ?
    {count:0,totalMs:0,maxMs:0} : null;
  function note(entries) {
    for (const {duration} of entries) {
      longTasks.count++;
      longTasks.totalMs += duration;
      longTasks.maxMs = Math.max(longTasks.maxMs,duration);
    }
  }
  const observer = longTasks && new PerformanceObserver(list => note(list.getEntries()));
  const contention = {pageHidden:document.hidden,longTasks};
  function visibility() { contention.pageHidden ||= document.hidden; }
  const meta = name => document.querySelector(`meta[name="${name}"]`)?.content ?? null;
  let onAbort;
  try {
    observer?.observe({type:'longtask'});
    document.addEventListener('visibilitychange',visibility,{signal});
    const report = await new Promise((resolve,reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort',onAbort,{once:true});
      worker.addEventListener('message',event => resolve(event.data),{once:true});
      worker.addEventListener('error',event => {
        event.preventDefault();
        resolve({version:1,error:'worker-failed'});
      },{once:true});
      worker.postMessage({plan,wasm,build:meta('offline-release'),runtimeHash:meta('gguf-runtime-version')});
    });
    signal.throwIfAborted();
    if (observer) note(observer.takeRecords());
    return report.error ? report : {...report,contention};
  } finally {
    worker.terminate();
    signal.removeEventListener('abort',onAbort);
    document.removeEventListener('visibilitychange',visibility);
    observer?.disconnect();
  }
}
