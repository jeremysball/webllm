// In-memory local queue: scoped pairing auth, explicit origin checks,
// job expiry, leases, idempotent results, bounded retries with backoff and
// duplicate suppression. Persistence is export/import JSON (offline fallback);
// the queue itself never touches the network or the filesystem.
import {createHash, randomUUID, timingSafeEqual} from 'node:crypto';
import {
  SCHEMA, RETRYABLE_ERROR_CODES, validateJobRequest, validateResult,
} from './contract.mjs';

const JOB_STATUSES = ['pending', 'leased', 'done', 'failed', 'cancelled', 'expired'];

function tokenMatches(presented, expected) {
  if (typeof presented !== 'string' || typeof expected !== 'string' || !expected) {
    return false;
  }
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function publicJob(job) {
  return {...job, params: structuredClone(job.params)};
}

export function createQueue({
  now = () => Date.now(), token, allowedOrigins = [],
  leaseMs = 30000, jobTtlMs = 300000, maxRetries = 3, backoffMs = 250,
} = {}) {
  if (!token) throw new Error('createQueue requires a pairing token.');
  const jobs = new Map();
  const results = new Map(); // resultId -> {hash, result}

  function authorize({token: presented, origin} = {}) {
    if (origin !== undefined && allowedOrigins.length &&
        !allowedOrigins.includes(origin)) {
      return {ok: false, code: 'forbidden-origin'};
    }
    if (!tokenMatches(presented, token)) return {ok: false, code: 'unauthorized'};
    return {ok: true};
  }

  function sweep() {
    const at = now();
    for (const job of jobs.values()) {
      if ((job.status === 'pending' || job.status === 'leased') && at > job.expiresAt) {
        job.status = 'expired';
        job.leaseId = undefined;
      } else if (job.status === 'leased' && at > job.leasedUntil) {
        job.status = 'pending';
        job.leaseId = undefined;
        job.leasedUntil = undefined;
      }
    }
  }

  return {
    enqueue(request, auth) {
      const gate = authorize(auth);
      if (!gate.ok) return gate;
      const validated = validateJobRequest(request);
      if (!validated.ok) return validated;
      const at = now();
      const job = {
        id: randomUUID(), presetId: validated.value.presetId,
        params: validated.value.params, status: 'pending', attempts: 0,
        createdAt: at, expiresAt: at + jobTtlMs, notBefore: at,
      };
      jobs.set(job.id, job);
      return {ok: true, job: publicJob(job)};
    },
    leaseNext(auth) {
      const gate = authorize(auth);
      if (!gate.ok) return null;
      sweep();
      const at = now();
      const next = [...jobs.values()]
        .filter((job) => job.status === 'pending' && job.notBefore <= at)
        .sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!next) return null;
      next.status = 'leased';
      next.leaseId = randomUUID();
      next.leasedUntil = at + leaseMs;
      next.attempts++;
      return {ok: true, job: publicJob(next)};
    },
    submitResult(result, auth) {
      const gate = authorize(auth);
      if (!gate.ok) return gate;
      const validated = validateResult(result);
      if (!validated.ok) return validated;
      const hash = createHash('sha256').update(canonical(result)).digest('hex');
      const prior = results.get(result.resultId);
      if (prior) {
        return prior.hash === hash
          ? {ok: true, duplicate: true}
          : {ok: false, code: 'result-conflict'};
      }
      sweep();
      const job = jobs.get(result.jobId);
      if (!job) return {ok: false, code: 'unknown-job'};
      if (job.status === 'cancelled') return {ok: false, code: 'job-cancelled'};
      if (job.status === 'expired' || now() > job.expiresAt) {
        job.status = 'expired';
        return {ok: false, code: 'job-expired'};
      }
      if (job.status !== 'leased') return {ok: false, code: 'job-not-leased'};
      if (job.presetId !== result.presetId) return {ok: false, code: 'preset-mismatch'};
      results.set(result.resultId, {hash, result: structuredClone(result)});
      if (result.status === 'failed' &&
          RETRYABLE_ERROR_CODES.includes(result.errorCode) &&
          job.attempts < maxRetries) {
        job.status = 'pending';
        job.leaseId = undefined;
        job.leasedUntil = undefined;
        job.notBefore = now() + backoffMs * 2 ** (job.attempts - 1);
        return {ok: true, duplicate: false, requeued: true, jobStatus: job.status};
      }
      job.status = result.status === 'failed' ? 'failed' : 'done';
      job.leaseId = undefined;
      job.leasedUntil = undefined;
      return {ok: true, duplicate: false, jobStatus: job.status};
    },
    cancelJob(id, auth) {
      const gate = authorize(auth);
      if (!gate.ok) return gate;
      const job = jobs.get(id);
      if (!job) return {ok: false, code: 'unknown-job'};
      if (job.status !== 'done' && job.status !== 'failed') {
        job.status = 'cancelled';
        job.leaseId = undefined;
      }
      return {ok: true, job: publicJob(job)};
    },
    sweep,
    getJob(id) {
      const job = jobs.get(id);
      return job ? publicJob(job) : undefined;
    },
    listResults() {
      return [...results.values()].map((entry) => structuredClone(entry.result));
    },
    exportState() {
      sweep();
      return {
        schema: SCHEMA, exportedAt: now(),
        jobs: [...jobs.values()].map(publicJob),
        results: [...results.values()].map((entry) => structuredClone(entry.result)),
      };
    },
    importState(state, auth) {
      const gate = authorize(auth);
      if (!gate.ok) return gate;
      if (!state || typeof state !== 'object' || state.schema !== SCHEMA ||
          !Array.isArray(state.jobs) || !Array.isArray(state.results)) {
        return {ok: false, code: 'invalid-state'};
      }
      for (const key of Object.keys(state)) {
        if (!['schema', 'exportedAt', 'jobs', 'results'].includes(key)) {
          return {ok: false, code: 'invalid-state', field: key};
        }
      }
      const importedResults = new Map();
      for (const result of state.results) {
        const validated = validateResult(result);
        if (!validated.ok) return validated;
        const hash = createHash('sha256').update(canonical(result)).digest('hex');
        importedResults.set(result.resultId, {hash, result: structuredClone(result)});
      }
      const importedJobs = new Map();
      for (const job of state.jobs) {
        if (!job || typeof job !== 'object' || typeof job.id !== 'string' ||
            !job.id || !JOB_STATUSES.includes(job.status) ||
            typeof job.presetId !== 'string' ||
            !Number.isFinite(job.createdAt) || !Number.isFinite(job.expiresAt)) {
          return {ok: false, code: 'invalid-state', field: 'jobs'};
        }
        importedJobs.set(job.id, publicJob(job));
      }
      jobs.clear();
      for (const [id, job] of importedJobs) jobs.set(id, job);
      results.clear();
      for (const [id, entry] of importedResults) results.set(id, entry);
      return {ok: true, jobs: jobs.size, results: results.size};
    },
  };
}
