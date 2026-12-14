const names = {
  connected:'Connection test', 'page-error':'Page error', rejection:'Promise rejected',
  prepare:'Preparation started', staging:'Model staged', cached:'Cache hit',
  loading:'Model loaded', ready:'Model ready', cancelled:'Cancelled',
  'prepare-failed':'Preparation failed', 'update-check':'Update check',
  'update-ready':'Update ready',
  runtime:'Runtime', device:'Device facts', 'app-console':'App warning',
};

export function developerPanel(getLink) {
  const el = id => document.getElementById(id);
  const release = document.querySelector('meta[name="offline-release"]')?.content;
  el('dev-build').textContent = release?.slice(0,10) || 'Unknown';
  const lan = el('loop-lan');
  const shareRuntime = el('loop-runtime');
  const address = el('loop-url');
  const secret = el('loop-token');
  // Hosted clients normally reach a different computer. No requests until Connect.
  lan.checked = !['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  function mode() {
    el('dev-mode').textContent = lan.checked
      ? 'Same network only. Enter the receiver address and 32-digit hex key. No jobs run.'
      : 'This computer only. The collector can run synthetic benchmarks.';
    el('dev-key-label').textContent = lan.checked ? 'LAN pairing key' : 'Pairing token';
    el('dev-recovery').hidden = lan.checked;
    el('dev-runtime-sharing').hidden = !lan.checked;
    if (!lan.checked) shareRuntime.checked = false;
    secret.value = '';
    address.value = lan.checked ? '' : 'http://127.0.0.1:8797';
    address.placeholder = lan.checked ? 'http://192.168.1.10:8798' : '';
    if (lan.checked) {
      try { address.value = sessionStorage.getItem('tabrun-receiver') || ''; }
      catch { /* storage may be disabled */ }
    }
  }
  mode();
  lan.addEventListener('change',mode);
  const list = el('dev-events');
  const now = () => new Date().toTimeString().slice(0,8);
  let active = false;
  let last = 0;
  let stale;
  function state(label) {
    el('dev-state').textContent = label;
    const live = label === 'Connected';
    el('dev-state').toggleAttribute('data-live',live);
    el('dev-test').disabled = !live;
  }
  function session(start) {
    active = start;
    clearTimeout(stale);
    last = 0;
    for (const control of [lan,address,secret,shareRuntime,el('loop-recover')]) control.disabled = start;
    if (!start) shareRuntime.checked = false;
    if (start) { secret.value = ''; el('dev-last').textContent = 'Waiting'; }
    el('dev-remote').textContent = 'No build announced';
    state(start ? 'Connecting…' : 'Disconnected');
  }
  function contact(id) {
    if (!active) return;
    last = Date.now();
    el('dev-last').textContent = now();
    if (lan.checked) {
      try { sessionStorage.setItem('tabrun-receiver',address.value); }
      catch { /* never store the key */ }
    }
    if (document.hidden) state('Paused');
    else state('Connected');
    el('dev-remote').textContent = /^[a-f0-9]{64}$/.test(id)
      ? 'Announced build ' + id.slice(0,10) + (id === release ? ' · current' : '')
      : 'No build announced';
    clearTimeout(stale);
    stale = setTimeout(()=>{
      if (active) state(document.hidden ? 'Paused' : 'No recent reply');
    },11000);
  }
  document.addEventListener('visibilitychange',()=>{
    if (active) state(document.hidden ? 'Paused' :
      Date.now()-last < 11000 ? 'Connected' : 'Reconnecting…');
  });
  function countDelivery(id, count = 1) {
    const field = el(id);
    field.textContent = String(Number(field.textContent) + count);
  }
  function dropped(count) {
    countDelivery('dev-failed', count);
    el('dev-note').textContent = `${count} diagnostic event(s) not sent: not connected or queue full.`;
  }
  function record(code,ms,outcome,detail) {
    if (!Object.hasOwn(names,code)) return;
    let label = names[code];
    if (code === 'runtime') {
      const {operation, run, phase, model, requested, observed, tokens, tokensPerSec,
        decodeMs, error, hostDecodeMs, residentDecodeMs, firstTokenMs, prefillMs, threads} = detail;
      label = `${operation} #${run} · ${phase} · ${model} · requested ${requested}`;
      if (observed) {
        const expected = requested === 'webnn' ? 'npu' : requested === 'onnx-cpu' ? 'cpu' : requested;
        label += ` · observed ${observed}`;
        if (observed !== 'unknown' && observed !== expected) label += ' (differs from request)';
      }
      if (error) label += ` · ${error}`;
      if (tokens !== undefined) label += ` · ${tokens} tokens`;
      if (threads !== undefined) label += ` · ${threads} worker threads`;
      if (tokensPerSec !== undefined) label += ` · ${tokensPerSec} tokens/s`;
      if (firstTokenMs !== undefined) label += ` · first token ${firstTokenMs} ms`;
      if (prefillMs !== undefined) label += ` · prefill ${prefillMs} ms`;
      if (decodeMs !== undefined) label += ` · decode ${operation === 'benchmark' ? 'median ' : ''}${decodeMs} ms`;
      if (hostDecodeMs !== undefined) label += ` · host decode median ${hostDecodeMs} ms`;
      if (residentDecodeMs !== undefined) label += ` · resident decode median ${residentDecodeMs} ms`;
    } else if (code === 'device') {
      label += ` · logical CPUs ${detail.cores ?? 'unknown'} · memory ≈ ${detail.memoryGiB ?? 'unknown'} GiB`;
      label += ' · GPU/NPU utilization unknown';
    } else if (code === 'app-console') label += ` · ${detail.warning}`;
    const item = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = now();
    const result = document.createElement('small');
    result.textContent = outcome;
    if (outcome !== 'Local') {
      countDelivery(outcome === 'Received' ? 'dev-delivered' : 'dev-failed');
    }
    item.append(time,label+(ms ? ' · '+ms+' ms elapsed' : ''),result);
    list.prepend(item);
    if (list.children.length>50) list.lastElementChild.remove();
  }
  el('dev-test').onclick = () => getLink()?.log('connected');
  el('dev-clear').onclick = () => {
    list.replaceChildren();
    el('dev-delivered').textContent = el('dev-failed').textContent = '0';
    el('dev-note').textContent = 'Local history cleared.';
  };
  el('dev-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(['Tabrun '+release,
        ...Array.from(list.children,li=>Array.from(li.childNodes,n=>n.textContent).join('  '))
      ].join('\n'));
      el('dev-note').textContent = 'Copied build ID and visible events.';
    } catch { el('dev-note').textContent = 'Clipboard unavailable.'; }
  };
  function watch(id,fn) {
    new MutationObserver(fn).observe(el(id),{childList:true,subtree:true,
      characterData:true,attributes:true,attributeFilter:['hidden']});
    fn();
  }
  const runtime = () => {
    el('dev-runtime').textContent = 'Selected · '+[el('model-name'),el('model-runtime')]
      .map(n=>n.textContent.trim()).filter(Boolean).join(' / ');
  };
  watch('model-name',runtime);
  watch('model-runtime',runtime);
  watch('offline-status',()=>{el('dev-offline').textContent=el('offline-status').textContent;});
  watch('update-status',()=>{el('dev-version').textContent=el('update-status').textContent;});
  watch('update-actions',()=>{el('dev-update').disabled=el('update-actions').hidden;});
  watch('reload-app',()=>{el('dev-reload').hidden=el('reload-app').hidden;});
  el('dev-update').onclick = () => el('check-app-update').click();
  el('dev-reload').onclick = () => el('reload-app').click();
  el('dev-diagnostics').onclick = () => {
    el('settings-general-tab').click();
    const details = el('device-diagnostics');
    details.open = true;
    requestAnimationFrame(()=>details.scrollIntoView({block:'start'}));
  };
  function unavailable() {
    if (!active) return;
    last = 0;
    clearTimeout(stale);
    state(document.hidden ? 'Paused' : 'No reply · retrying');
  }
  return {session,contact,record,dropped,unavailable};
}
