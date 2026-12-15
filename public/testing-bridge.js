import {gatherSignal, grantMs, invitationMs, pairIdentity, readSignal, signalCode,
  verifyPeer} from './testing-signal.js';
import {inferenceInventory,isInferenceReceipt,parseInferencePlan} from './inference-contract.js';

const label = 'tabrun-testing-v1';
const failed = 'Pairing failed. Check the code and use a fresh invitation.';
const limit = 64;
const planLimit = 1024;
const receiptLimit = 24576;
const inferenceTimeout = 90_000;
const pulseMs = 1_000;
const quietMs = 4_000;
const disconnected = 'Disconnected';
const operations = Object.freeze({
  benchmark:'Fixed SHA-256 benchmark',
  'model-setup':'Model setup fixture',
  chat:'Chat fixture',
  omp:'OMP provider fixture',
  ui:'UI fixture',
  inference:'Cached Chat inference',
});

export function testingBridge(root, infer) {
  if (!root) return;
  const get = name => root.querySelector('#testing-' + name);
  const incoming = get('incoming'), outgoing = get('outgoing'), qr = get('qr');
  const state = get('state'), result = get('result'), identity = get('identity'), fault = get('fault');
  const operation = get('operation'), fixtureScope = get('fixture-scope');
  const inferenceScope = get('inference-scope');
  const planField = document.querySelector('#testing-inference-plan');
  const trace = document.querySelector('#testing-inference-receipt');
  const localRun = document.querySelector('#inference-local-run');
  const localCancel = document.querySelector('#inference-local-cancel');
  const localStatus = document.querySelector('#inference-local-status');
  const exportTrace = document.querySelector('#inference-export');
  document.querySelector('#testing-inference-inventory').value = JSON.stringify(inferenceInventory,null,2);
  const defaultPlan = JSON.stringify({version:1,fixture:'arithmetic',variants:[{}]},null,2);
  planField.value = defaultPlan;
  let local;

  function inferenceStatus(report) {
    if (report.error || report.runs.some(run => run.error)) return 'Inference failed';
    return 'Inference finished';
  }

  function setTrace(report) {
    trace.value = report ? JSON.stringify(report,null,2) : '';
    exportTrace.disabled = !report;
  }

  function parsePlan(text) {
    if (text.length <= planLimit) try {
      const input = JSON.parse(text);
      return {input, parsed:parseInferencePlan(input)};
    } catch { /* Report a fixed schema error, never untrusted input. */ }
  }

  exportTrace.addEventListener('click',() => {
    if (!trace.value) return;
    const url = URL.createObjectURL(new Blob([trace.value],{type:'application/json'}));
    const download = document.createElement('a');
    download.download = 'tabrun-inference-v1.json';
    download.href = url;
    download.click();
    setTimeout(() => URL.revokeObjectURL(url),1000);
  });

  localRun.addEventListener('click',async () => {
    if (local || execution || session?.role === 'controller') return;
    const plan = parsePlan(planField.value);
    if (!plan) { localStatus.textContent = 'Invalid inference plan'; return; }
    const controller = local = new AbortController();
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(inferenceTimeout)]);
    setTrace();
    localStatus.textContent = 'Running cached Chat inference…';
    render();
    try {
      const report = await infer(plan.parsed,signal);
      signal.throwIfAborted();
      setTrace(report);
      localStatus.textContent = inferenceStatus(report);
    } catch {
      localStatus.textContent = signal.aborted ? 'Canceled' : 'Inference failed';
    } finally { local = undefined; render(); }
  });
  localCancel.addEventListener('click',() => local?.abort());
  const banner = document.querySelector('#testing-banner'), end = get('disconnect');
  const camera = get('camera'), scanButton = get('scan');
  let session, execution, scan;

  function render() {
    const s = session;
    const host = s?.role === 'laptop';
    const approval = host && s.phase === 'confirm';
    for (const name of ['start','join','relay']) get(name).hidden = Boolean(s);
    scanButton.hidden = s?.phase !== 'exchange' && s?.role !== 'relay';
    scanButton.textContent = scan ? 'Close camera' : 'Scan QR with camera';
    camera.hidden = !scan;
    end.hidden = !s;
    get('input-row').hidden = s?.phase !== 'exchange';
    get('output-row').hidden = !outgoing.value;
    for (const name of ['approve','reject']) get(name).hidden = !approval;
    get('fixture-row').hidden = !approval;
    get('inference-row').hidden = !approval;
    localRun.disabled = Boolean(local || execution || s?.role === 'controller');
    localCancel.disabled = !local;
    get('operation-row').hidden = s?.role !== 'controller' || !s.grant;
    operation.disabled = Boolean(s?.active);
    get('pause').hidden = !(host && s.grant);
    get('pause').textContent = s?.paused ? 'Resume' : 'Pause';
    get('run').hidden = get('cancel').hidden = s?.role !== 'controller';
    get('run').disabled = !(s?.phase === 'approved' && !s.active);
    get('cancel').disabled = !(s?.phase === 'approved' && s.active);
    identity.textContent = s?.identity ?? '';
    get('identity-row').hidden = !s?.identity;
    const date = get('expiry');
    const expires = s?.grant ?? s?.expires;
    date.textContent = expires ? new Date(expires).toLocaleTimeString() : '';
    get('expiry-row').hidden = !expires;
    const action = s?.active ? ` · ${operations[s.active.operation]} running` : '';
    banner.hidden = !host;
    const clock = expires ? ` · Expires at ${date.textContent}` : '';
    const summary = host ? `${s.grant ? 'Sisyphus controller · ' : 'Testing session · '}${state.textContent}${action}${clock}` : '';
    const announcement = banner.querySelector('span');
    if (announcement.textContent !== summary) announcement.textContent = summary;
  }

  function closeCamera() {
    scan?.abort();
    scan = undefined;
  }

  function clearCodes() {
    incoming.value = outgoing.value = '';
    qr.width = qr.height = 0;
    qr.hidden = true;
    get('show-qr').textContent = 'Show QR';
  }

  function setPhase(s, phase, text) {
    if (s !== session) return;
    s.phase = phase;
    if (state.textContent !== text) state.textContent = text;
    render();
  }

  function stop(text = disconnected, announce = true) {
    const s = session;
    if (!s) return;
    if (announce) send(s,'disconnect');
    session = undefined;
    closeCamera();
    clearTimeout(s.timer);
    clearInterval(s.pulse);
    clearTimeout(s.active?.timer);
    s.active?.controller?.abort();
    s.life.abort();
    s.channel?.close();
    s.peer?.close();
    result.textContent = fault.textContent = '';
    result.dataset.runOutcome = 'interrupted';
    fixtureScope.checked = false;
    inferenceScope.checked = false;
    planField.value = defaultPlan;
    setTrace();
    operation.length = 1;
    operation.selectedIndex = 0;
    clearCodes();
    state.textContent = text;
    render();
  }

  function send(s, type, detail) {
    if (s.channel?.readyState !== 'open' || s.channel.bufferedAmount > receiptLimit) return false;
    try {
      const wire = JSON.stringify({session:s.id, type, ...detail});
      if (wire.length > receiptLimit) return false;
      s.channel.send(wire);
      return true;
    } catch { return false; }
  }

  function setDeadline(s, ms, error) {
    clearTimeout(s.timer);
    s.deadline = performance.now() + ms;
    s.wallDeadline = Date.now() + ms;
    s.timer = setTimeout(() => { if (s === session) stop(error); }, ms);
  }

  function expired(s) {
    if (s !== session) return true;
    if (s.deadline === undefined || (performance.now() < s.deadline && Date.now() < s.wallDeadline)) return false;
    stop(s.grant ? 'Testing grant expired' : s.role === 'relay' ? 'QR relay cleared' : 'Invitation expired');
    return true;
  }

  function begin(role) {
    const life = new AbortController();
    const peer = new RTCPeerConnection({iceServers:[]});
    const s = session = {role, peer, life, lastRun:0, authority:0};
    result.textContent = fault.textContent = '';
    clearCodes();
    peer.addEventListener('connectionstatechange', () => {
      if (peer.connectionState === 'connected') linked(s);
      else if (peer.connectionState === 'disconnected') interrupt(s);
      else if (peer.connectionState === 'failed') stop('Disconnected: local connection failed',false);
    },{signal:life.signal});
    return s;
  }

  function bindChannel(s, channel) {
    if (s.channel || channel.label !== label || !channel.ordered) { channel.close(); return; }
    s.channel = channel;
    const options = {signal:s.life.signal};
    channel.addEventListener('open',() => linked(s),options);
    channel.addEventListener('close',() => stop(disconnected,false),options);
    channel.addEventListener('message',event => receive(s,event.data),options);
    linked(s);
  }

  async function linked(s) {
    if (s !== session || !s.identity || s.peer.connectionState !== 'connected' ||
        s.channel?.readyState !== 'open' || expired(s)) return;
    if (!s.verified) {
      if (s.verifying) return;
      s.verifying = true;
      try { s.verified = await verifyPeer(s.peer,s.remote); }
      catch { s.verified = false; }
      s.verifying = false;
      if (expired(s)) return;
      if (!s.verified) { stop('Peer certificate could not be verified'); return; }
      if (s.peer.connectionState !== 'connected' || s.channel.readyState !== 'open') return;
    }
    if (s.grant) {
      if (s.role === 'laptop') publishGrant(s);
    } else if (s.phase === 'connecting') {
      if (s.role === 'laptop') setPhase(s,'confirm','Compare the code with Sisyphus before approving.');
      else setPhase(s,'waiting','Waiting for laptop approval');
    }
  }

  function interrupt(s) {
    if (s !== session) return;
    if (!s.grant) {
      if (s.phase === 'confirm' || s.phase === 'waiting') setPhase(s,'connecting','Connection interrupted');
      return;
    }
    if (s.role === 'laptop') {
      if (s.phase !== 'interrupted') s.authority++;
      s.lastPing = undefined;
      s.active?.controller.abort();
    } else if (s.active) {
      clearTimeout(s.active.timer);
      s.active = undefined;
      result.textContent = 'Test interrupted';
      result.dataset.runOutcome = 'interrupted';
    }
    setPhase(s,'interrupted','Connection interrupted');
  }

  function expireHeartbeat(s) {
    if (s.lastPing !== undefined && performance.now() - s.lastPing >= quietMs) interrupt(s);
  }

  function showGrant(s) {
    if (s.paused) setPhase(s,'paused','Paused');
    else if (s.inference && s.lastPing === undefined)
      setPhase(s,'interrupted','Waiting for controller heartbeat');
    else setPhase(s,'approved','Approved for testing');
  }

  function publishGrant(s) {
    if (expired(s) || s.peer.connectionState !== 'connected') return;
    expireHeartbeat(s);
    if (!send(s,'grant',{paused:s.paused, fixtures:s.fixtures, inference:s.inference, authority:s.authority,
      remaining:Math.min(s.wallDeadline - Date.now(),Math.ceil(s.deadline - performance.now()))})) {
      interrupt(s);
      return;
    }
    showGrant(s);
  }

  function approve(s) {
    if (s.role !== 'laptop' || s.phase !== 'confirm' || expired(s) || s.peer.connectionState !== 'connected') return;
    s.grant = Date.now() + grantMs;
    s.paused = false;
    s.fixtures = fixtureScope.checked;
    s.inference = inferenceScope.checked;
    setDeadline(s,grantMs,'Testing grant expired');
    publishGrant(s);
    s.pulse = setInterval(() => publishGrant(s),pulseMs);
  }

  function receive(s, raw) {
    const cap = s.role === 'laptop' ? planLimit + 192 : receiptLimit;
    if (s !== session || expired(s) || typeof raw !== 'string' || raw.length > cap) return;
    let packet;
    try { packet = JSON.parse(raw); } catch { return; }
    if (packet?.session !== s.id) return;
    if (packet.type === 'disconnect') { stop(disconnected,false); return; }
    if (s.role === 'laptop') receiveCommand(s,packet);
    else receiveReceipt(s,packet);
  }

  function receiveCommand(s, packet) {
    if (!s.verified || !s.grant || s.peer.connectionState !== 'connected') return;
    expireHeartbeat(s);
    if (packet.type === 'alive' && s.inference && packet.authority === s.authority) {
      s.lastPing = performance.now();
      showGrant(s);
      return;
    }
    if (!Number.isSafeInteger(packet.run)) return;
    if (packet.type === 'cancel' && s.active?.run === packet.run) s.active.controller.abort();
    if (packet.type !== 'run' || packet.run <= s.lastRun || packet.run > limit) return;
    s.lastRun = packet.run;
    const id = packet.operation;
    if (s.phase !== 'approved' || packet.authority !== s.authority || execution || local ||
        typeof id !== 'string' || !Object.hasOwn(operations,id) ||
        (id === 'inference' ? !s.inference : id !== 'benchmark' && !s.fixtures)) {
      send(s,'receipt',{run:packet.run,outcome:'canceled'});
      return;
    }
    let plan;
    if (id === 'inference') {
      try {
        if (JSON.stringify(packet.plan)?.length <= planLimit) plan = parseInferencePlan(packet.plan);
      } catch { /* Untrusted plan. */ }
      if (!plan) { send(s,'receipt',{run:packet.run,outcome:'failed'}); return; }
    }
    void runTest(s,packet.run,id,plan);
  }

  function receiveReceipt(s, packet) {
    if (packet.type === 'grant' && ['waiting','approved','paused','interrupted'].includes(s.phase) &&
        s.peer.connectionState === 'connected' &&
        typeof packet.paused === 'boolean' && typeof packet.fixtures === 'boolean' &&
        (packet.inference === undefined || typeof packet.inference === 'boolean') &&
        Number.isSafeInteger(packet.authority) && packet.authority >= s.authority &&
        Number.isSafeInteger(packet.remaining) &&
        packet.remaining > 0 && packet.remaining <= grantMs) {
      if (!s.grant) {
        s.grant = Date.now() + packet.remaining;
        s.fixtures = packet.fixtures;
        s.inference = packet.inference === true;
        for (const [id,label] of Object.entries(operations)) {
          if (id === 'inference' ? s.inference : id !== 'benchmark' && s.fixtures)
            operation.add(new Option(label,id));
        }
        setDeadline(s,packet.remaining,'Testing grant expired');
        s.pulse = setInterval(() => {
          if (performance.now() - s.lastPulse >= quietMs) interrupt(s);
        },pulseMs);
        clearCodes();
      }
      if (s.fixtures !== packet.fixtures || s.inference !== (packet.inference === true)) {
        stop('Testing scope changed'); return;
      }
      if (packet.authority !== s.authority && s.active) {
        clearTimeout(s.active.timer);
        s.active = undefined;
        result.textContent = 'Canceled';
        result.dataset.runOutcome = 'interrupted';
      }
      s.authority = packet.authority;
      s.lastPulse = performance.now();
      if (s.inference) send(s,'alive',{authority:s.authority});
      setPhase(s,packet.paused ? 'paused' : 'approved',packet.paused ? 'Paused' : 'Approved for testing');
    } else if (packet.type === 'receipt' && s.active && packet.run === s.active.run &&
        ['done','canceled','failed'].includes(packet.outcome)) {
      const benchmark = s.active.operation === 'benchmark';
      const inference = s.active.operation === 'inference';
      const value = inference ? packet.report : benchmark ? packet.ms : packet.passed;
      const valid = packet.outcome !== 'done' || (inference ? isInferenceReceipt(value,s.active.plan) :
        Number.isSafeInteger(value) && value >= (benchmark ? 0 : 1) && value <= (benchmark ? grantMs : 100));
      result.dataset.runOutcome = valid ? packet.outcome : 'failed';
      showResult(s.active.operation,result.dataset.runOutcome,value);
      clearTimeout(s.active.timer);
      s.active = undefined;
      render();
    }
  }

  function showResult(id,outcome,value) {
    if (outcome !== 'done') result.textContent = outcome === 'canceled' ? 'Canceled' : 'Test failed';
    else if (id === 'inference') { setTrace(value); result.textContent = inferenceStatus(value); }
    else result.textContent = id === 'benchmark' ? `SHA-256 · 64 MiB · ${value} ms in Web Crypto` :
      `${operations[id]} passed (${value} checks)`;
  }

  async function benchmark(s,signal) {
    const block = new Uint8Array(1024 * 1024);
    let ms = 0;
    for (let i = 0; i < 64; i++) {
      expired(s);
      signal.throwIfAborted();
      block[0] = i;
      const start = performance.now();
      await crypto.subtle.digest('SHA-256',block);
      ms += performance.now() - start;
    }
    return Math.round(ms);
  }

  async function runTest(s,run,id,plan) {
    const controller = new AbortController();
    const signal = id === 'inference' ?
      AbortSignal.any([controller.signal,AbortSignal.timeout(inferenceTimeout)]) : controller.signal;
    execution = s.active = {run,controller,operation:id};
    result.textContent = '';
    render();
    let value, outcome = 'done';
    try {
      if (id === 'benchmark') value = await benchmark(s,signal);
      else if (id === 'inference') value = await infer(plan,signal);
      else value = await (await import('./testing-operations.js')).runTestingSuite(id,signal);
      signal.throwIfAborted();
    } catch { outcome = signal.aborted ? 'canceled' : 'failed'; }
    execution = undefined;
    if (expired(s)) { render(); return; }
    s.active = undefined;
    const key = id === 'inference' ? 'report' : id === 'benchmark' ? 'ms' : 'passed';
    send(s,'receipt',{run,outcome,...(outcome === 'done' ? {[key]:value} : {})});
    showResult(id,outcome,value);
    render();
  }

  async function offer() {
    if (session) return;
    const s = begin('laptop');
    s.id = crypto.randomUUID();
    s.expires = Date.now() + invitationMs;
    setDeadline(s,invitationMs,'Invitation expired');
    setPhase(s,'preparing','Preparing invitation…');
    try {
      bindChannel(s,s.peer.createDataChannel(label));
      const description = await gatherSignal(s.peer,await s.peer.createOffer(),s.life.signal);
      s.offer = description.sdp;
      const value = await signalCode({...s,description});
      if (session !== s || expired(s)) return;
      outgoing.value = value;
      setPhase(s,'exchange','Invitation ready. Share it privately.');
    } catch { if (session === s) stop(failed); }
  }

  async function exchange() {
    const s = session;
    if (s?.phase !== 'exchange' || expired(s)) return;
    const host = s.role === 'laptop', value = incoming.value;
    closeCamera();
    setPhase(s,'reading','Checking pairing code…');
    fault.textContent = '';
    let packet;
    try { packet = await readSignal(value,host ? 'answer' : 'offer'); }
    catch { /* Report only if this exchange still owns the panel. */ }
    if (expired(s)) return;
    if (!packet) fault.textContent = 'Invalid pairing code.';
    if (packet && host && (packet.id !== s.id || packet.expires !== s.expires)) {
      fault.textContent = 'This answer is not for this invitation.';
      packet = undefined;
    }
    if (packet && !host && (packet.expires <= Date.now() || packet.expires > Date.now() + invitationMs + 10_000)) {
      fault.textContent = 'Invitation expired or clocks disagree.';
      packet = undefined;
    }
    if (!packet) { setPhase(s,'exchange',host ? 'Invitation ready' : 'Enter the laptop invitation'); return; }
    clearCodes();
    s.remote = packet.sdp;
    setPhase(s,'connecting','Establishing encrypted connection…');
    try {
      if (!host) {
        s.id = packet.id;
        s.expires = packet.expires;
        s.offer = packet.sdp;
        setDeadline(s,Math.min(invitationMs,packet.expires - Date.now()),'Invitation expired');
        s.peer.addEventListener('datachannel',({channel}) => bindChannel(s,channel),{signal:s.life.signal});
      }
      await s.peer.setRemoteDescription({type:packet.type,sdp:packet.sdp});
      if (host) s.identity = await pairIdentity(s.id,s.offer,packet.sdp);
      else {
        const description = await gatherSignal(s.peer,await s.peer.createAnswer(),s.life.signal);
        s.identity = await pairIdentity(s.id,s.offer,description.sdp);
        const value = await signalCode({...s,description});
        if (session !== s || expired(s)) return;
        outgoing.value = value;
        setPhase(s,'connecting','Answer ready. Return it privately to the laptop.');
      }
      linked(s);
    } catch { if (session === s) stop(failed); }
  }

  get('start').addEventListener('click',() => { void offer().catch(() => { state.textContent = 'WebRTC is unavailable.'; }); });
  get('join').addEventListener('click',() => {
    if (session) return;
    try { setPhase(begin('controller'),'exchange','Enter the laptop invitation'); }
    catch { state.textContent = 'WebRTC is unavailable.'; }
  });
  get('relay').addEventListener('click',() => {
    if (session) return;
    const s = session = {role:'relay',life:new AbortController()};
    setPhase(s,'relay','Scan a Tabrun QR. This phone does not join the session.');
  });
  get('exchange').addEventListener('click',() => { void exchange(); });
  scanButton.addEventListener('click',async () => {
    const s = session;
    if (!s || (s.role !== 'relay' && s.phase !== 'exchange') || expired(s)) return;
    if (scan) { closeCamera(); render(); return; }
    const controller = scan = new AbortController();
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(60_000)]);
    fault.textContent = '';
    render();
    try {
      const {scanPairingQr} = await import('./testing-qr-camera.js');
      signal.throwIfAborted();
      const value = await scanPairingQr(camera,signal);
      if (expired(s) || scan !== controller) return;
      if (!value) { fault.textContent = 'Camera closed. Paste a code instead.'; return; }
      if (s.role === 'relay') {
        setDeadline(s,invitationMs,'QR relay cleared');
        clearCodes();
        outgoing.value = value;
        setPhase(s,'relay','QR ready to relay. Show it to the other device.');
        void toggleQr();
      } else incoming.value = value;
    } catch {
      if (session === s && scan === controller) fault.textContent = 'Camera unavailable or scan timed out. Paste a code instead.';
    } finally {
      if (scan === controller) { closeCamera(); render(); }
    }
  });
  root.closest('dialog')?.addEventListener('close',() => { if (scan) { closeCamera(); render(); } });
  async function toggleQr() {
    const value = outgoing.value;
    if (!value) return;
    if (!qr.hidden) { qr.hidden = true; qr.width = qr.height = 0; }
    else {
      try {
        const {default:encodeQR} = await import('qr');
        if (outgoing.value !== value) return;
        const matrix = encodeQR(value,'raw',{ecc:'low',border:4});
        const scale = 4;
        qr.width = qr.height = matrix.length * scale;
        const ctx = qr.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0,0,qr.width,qr.height);
        ctx.fillStyle = '#000';
        matrix.forEach((row,y) => row.forEach((dark,x) => { if (dark) ctx.fillRect(x*scale,y*scale,scale,scale); }));
        qr.hidden = false;
      } catch { if (outgoing.value === value) fault.textContent = 'QR unavailable. Copy the pairing code instead.'; }
    }
    get('show-qr').textContent = qr.hidden ? 'Show QR' : 'Hide QR';
  }
  get('show-qr').addEventListener('click',() => { void toggleQr(); });
  get('approve').addEventListener('click',() => { if (session) approve(session); });
  get('reject').addEventListener('click',() => stop('Controller rejected'));
  get('pause').addEventListener('click',() => {
    const s = session;
    if (s?.role !== 'laptop' || !s.grant || expired(s)) return;
    s.paused = !s.paused;
    s.authority++;
    s.lastPing = undefined;
    if (s.paused) s.active?.controller.abort();
    publishGrant(s);
  });
  get('run').addEventListener('click',() => {
    const s = session;
    if (s?.role !== 'controller' || s.phase !== 'approved' || s.active || expired(s)) return;
    if (s.lastRun >= limit) { stop('Testing run limit reached'); return; }
    const id = operation.value;
    const plan = id === 'inference' ? parsePlan(planField.value) : undefined;
    if (id === 'inference') {
      setTrace();
      if (!plan) { result.textContent = 'Invalid inference plan'; return; }
    }
    const run = ++s.lastRun;
    if (!send(s,'run',{run,operation:id,authority:s.authority,...(plan && {plan:plan.input})})) {
      interrupt(s); return;
    }
    const timer = setTimeout(() => {
      if (s !== session || s.active?.run !== run) return;
      send(s,'cancel',{run});
      interrupt(s);
    },id === 'inference' ? inferenceTimeout + 5_000 : 30_000);
    s.active = {run,operation:id,timer,plan:plan?.parsed};
    result.dataset.runOutcome = 'running';
    result.textContent = `Running ${operations[id]}`;
    render();
  });
  get('cancel').addEventListener('click',() => {
    const s = session;
    if (s?.active && s.role === 'controller') send(s,'cancel',{run:s.active.run});
  });
  end.addEventListener('click',() => stop());
  banner.querySelector('button').addEventListener('click',() => stop());
  window.addEventListener('pagehide',() => { local?.abort(); stop(); });
  render();
}
