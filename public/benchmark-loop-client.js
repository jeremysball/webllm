// Opt-in browser runner for the local benchmark loop. Nothing here polls
// until start() or pollOnce() is called explicitly, and the runner refuses
// non-loopback base URLs (the pairing token is loopback-only, any
// scheme). It pauses while the tab is hidden, keeps at most one
// pending result for reload recovery (only resubmitted with stored
// consent), and submits with bounded retries and backoff. Secrets (the
// pairing token) stay in memory/storage the caller chose; they are never
// included in results or status text.

export const LOOP_SCHEMA = 'webllm-benchmark-loop-v1';
const PENDING_KEY = 'webllm-bench-pending-result';
const CONSENT_KEY = 'webllm-bench-recover-consent';

export function isLoopbackBaseUrl(baseUrl) {
  let url;
  try { url = new URL(baseUrl); } catch { return false; }
  // Loopback hosts only, for http and https alike: the pairing token
  // must never be sent to a non-loopback server, whatever the scheme.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return url.hostname === '127.0.0.1' || url.hostname === 'localhost' ||
    url.hostname === '[::1]' || url.hostname === '::1';
}

function memoryStorage() {
  const values = new Map();
  return {
    get: (key) => values.get(key),
    set: (key, value) => values.set(key, value),
    delete: (key) => values.delete(key),
  };
}

function defaultStorage() {
  try {
    return {
      get: (key) => globalThis.localStorage?.getItem(key) ?? undefined,
      set: (key, value) => globalThis.localStorage?.setItem(key, value),
      delete: (key) => globalThis.localStorage?.removeItem(key),
    };
  } catch { return memoryStorage(); }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const defaultIsHidden = () => globalThis.document?.hidden === true;

function errorCodeOf(error) {
  if (error?.name === 'AbortError' || error?.code === 'timeout') return 'timeout';
  if (error?.name === 'NotSupportedError') return 'unsupported-device-route';
  return 'runner-error';
}

export function createRunner({
  baseUrl, token, fetchImpl, handlers = {}, storage = defaultStorage(),
  sleep = defaultSleep, isHidden = defaultIsHidden, now = () => Date.now(),
  enabled = true, maxSubmitAttempts = 3, backoffMs = 250, onStatus,
  leaseRenewMs, onContact, onUnavailable,
} = {}) {
  if (!isLoopbackBaseUrl(baseUrl)) {
    throw new Error('Benchmark collector base URL must be loopback ' +
      'over http or https.');
  }
  if (!token) throw new Error('Benchmark runner requires a pairing token.');
  const doFetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const base = String(baseUrl).replace(/\/+$/, '');
  let stopped = false;
  let looping = false;
  let polling = false;
  let activeController = null;

  function status(text) {
    try { onStatus?.(text); } catch { /* status display is best-effort */ }
  }
  function authHeaders(json = false) {
    return {authorization: `Bearer ${token}`,
      ...(json ? {'content-type': 'application/json'} : {})};
  }

  // Lease heartbeat: renews the current lease while a handler (and any
  // offline submit retries) are in flight, so long jobs are not
  // re-leased underneath this runner. Failures are ignored here — the
  // next beat retries, and the server rejects a stale submission.
  function startHeartbeat(job) {
    if (!job?.leaseId) return () => {};
    const interval = leaseRenewMs ?? (Number.isFinite(job.leasedUntil)
      ? Math.max(25, Math.floor((job.leasedUntil - now()) / 3))
      : 10000);
    if (!Number.isFinite(interval) || interval <= 0) return () => {};
    const timer = setInterval(() => {
      Promise.resolve()
        .then(() => doFetch(
          `${base}/jobs/${encodeURIComponent(job.id)}/lease/renew`, {
            method: 'POST', headers: authHeaders(true),
            body: JSON.stringify({leaseId: job.leaseId}),
          }))
        .catch(() => {});
    }, interval);
    timer?.unref?.();
    return () => clearInterval(timer);
  }

  async function submitWithRetries(result) {
    const body = JSON.stringify(result);
    let lastStatus = 0;
    for (let attempt = 1; attempt <= maxSubmitAttempts; attempt++) {
      try {
        const response = await doFetch(`${base}/results`, {
          method: 'POST', headers: authHeaders(true), body,
        });
        lastStatus = response.status ?? (response.ok ? 200 : 500);
        if (response.ok || lastStatus === 200 || lastStatus === 201) {
          storage.delete(PENDING_KEY);
          return {status: 'submitted', attempts: attempt};
        }
        if (lastStatus !== 429 && lastStatus < 500) {
          return {status: 'rejected', httpStatus: lastStatus, attempts: attempt};
        }
      } catch {
        lastStatus = 0;
      }
      if (attempt < maxSubmitAttempts) await sleep(backoffMs * 2 ** (attempt - 1));
    }
    return {status: 'submit-failed', httpStatus: lastStatus, attempts: maxSubmitAttempts};
  }

  const runner = {
    isEnabled: () => enabled && !stopped,
    setRecoverConsent(granted) {
      if (granted) storage.set(CONSENT_KEY, '1');
      else storage.delete(CONSENT_KEY);
    },
    // Resubmits a stored pending result after reload, only with consent.
    async recover() {
      if (!enabled || stopped) return {status: enabled ? 'stopped' : 'disabled'};
      if (storage.get(CONSENT_KEY) !== '1') return {status: 'no-consent'};
      const raw = storage.get(PENDING_KEY);
      if (!raw) return {status: 'idle'};
      let result;
      try { result = JSON.parse(raw); } catch { storage.delete(PENDING_KEY); return {status: 'idle'}; }
      status('Recovering pending benchmark result…');
      return submitWithRetries(result);
    },
    async pollOnce() {
      if (!enabled) return {status: 'disabled'};
      if (stopped) return {status: 'stopped'};
      if (polling) return {status: 'busy'};
      if (isHidden()) { status('Paused while tab is hidden.'); return {status: 'paused-hidden'}; }
      polling = true;
      let stopHeartbeat = () => {};
      try {
      let leaseResponse;
      try {
        leaseResponse = await doFetch(`${base}/jobs/next`, {headers: authHeaders(),
          cache: 'no-store', redirect: 'error'});
      } catch {
        if (stopped) return {status: 'stopped'};
        onUnavailable?.();
        status('Collector unreachable; will retry on next poll.');
        return {status: 'unreachable'};
      }
      if (!stopped && leaseResponse.ok) {
        try { onContact?.(leaseResponse.headers?.get('X-Tabrun-Release')); }
        catch { /* Diagnostics must never strand a lease. */ }
      }
      if (leaseResponse.status === 204) return {status: 'idle'};
      if (!leaseResponse.ok && leaseResponse.status !== 200) {
        if (stopped) return {status: 'stopped'};
        onUnavailable?.();
        status('Collector refused connection. Check the address and token.');
        return {status: 'error', httpStatus: leaseResponse.status};
      }
      let payload;
      try { payload = await leaseResponse.json(); } catch { return {status: 'idle'}; }
      const job = payload?.job;
      if (!job) return {status: 'idle'};
      if (stopped) return {status: 'stopped', jobId: job.id, presetId: job.presetId};
      status(`Running preset ${job.presetId}…`);
      const startedAt = now();
      const handler = handlers[job.presetId];
      stopHeartbeat = startHeartbeat(job);
      let outcome;
      let handlerSettled = null;
      if (typeof handler !== 'function') {
        outcome = {status: 'failed', errorCode: 'runner-error', metrics: {}};
      } else {
        const timeoutMs = job.params?.timeoutMs ?? 30000;
        const controller = new AbortController();
        activeController = controller;
        let timer;
        try {
          const timedOut = new Promise((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              const error = new Error('preset timed out');
              error.code = 'timeout'; error.name = 'AbortError';
              reject(error);
            }, timeoutMs);
          });
          const handlerPromise = Promise.resolve()
            .then(() => handler(job.params ?? {}, {signal: controller.signal, job}));
          handlerSettled = handlerPromise.then(() => {}, () => {});
          const value = await Promise.race([handlerPromise, timedOut]);
          outcome = {status: value?.status ?? 'complete',
            metrics: value?.metrics ?? {}, errorCode: value?.errorCode};
        } catch (error) {
          outcome = {status: errorCodeOf(error) === 'unsupported-device-route' ?
            'unsupported' : 'failed', errorCode: errorCodeOf(error), metrics: {}};
        } finally { clearTimeout(timer); }
        // The timeout race above may settle first, but this poll must
        // not return (and the next poll must not start a second handler
        // on the same context) until the timed-out handler actually
        // settles, even if it ignored the abort signal.
        if (handlerSettled) await handlerSettled;
        activeController = null;
      }
      if (stopped) {
        // Stopped mid-run: submit nothing. The lease lapses server-side
        // and the job becomes available to a later runner again.
        status('Benchmark runner stopped.');
        return {status: 'stopped', jobId: job.id, presetId: job.presetId};
      }
      const result = {
        schema: LOOP_SCHEMA,
        resultId: `${job.id}:${job.leaseId ?? 'lease'}`,
        jobId: job.id, presetId: job.presetId, status: outcome.status,
        ...(job.leaseId ? {leaseId: job.leaseId} : {}),
        startedAt, finishedAt: now(), metrics: outcome.metrics ?? {},
        ...(outcome.errorCode ? {errorCode: outcome.errorCode} : {}),
        attempt: Number.isInteger(job.attempts) ? job.attempts - 1 : 0,
      };
      storage.set(PENDING_KEY, JSON.stringify(result));
      const submitted = await submitWithRetries(result);
      status(submitted.status === 'submitted' ? 'Result submitted.' :
        'Result not submitted; kept for recovery.');
      return {...submitted, jobId: job.id, presetId: job.presetId};
      } finally {
        stopHeartbeat();
        activeController = null;
        polling = false;
      }
    },
    async start(pollIntervalMs = 2000) {
      if (!enabled || looping) return {status: enabled ? 'already-running' : 'disabled'};
      looping = true;
      try {
        await runner.recover();
        while (!stopped) {
          await runner.pollOnce();
          if (!stopped) await sleep(pollIntervalMs);
        }
      } finally { looping = false; }
      return {status: 'stopped'};
    },
    stop() {
      stopped = true;
      try { activeController?.abort(); } catch { /* handler already settled */ }
      status('Benchmark runner stopped.');
    },
  };
  return runner;
}
