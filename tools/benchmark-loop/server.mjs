// Loopback-only collector HTTP server. Disabled unless explicitly created
// and listened; binds to 127.0.0.1 by default in startCollector. Every
// endpoint except /health requires the scoped pairing token and, when the
// browser sends an Origin, an allowlisted origin.
import {createServer} from 'node:http';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {SCHEMA} from './contract.mjs';
import {createQueue} from './queue.mjs';

const MAX_BODY_BYTES = 128 * 1024;

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('payload too large');
      error.code = 'payload-too-large';
      throw error;
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try { return JSON.parse(text); }
  catch {
    const error = new Error('malformed JSON');
    error.code = 'malformed-json';
    throw error;
  }
}

function tokenMatches(presented, expected) {
  if (typeof presented !== 'string' || typeof expected !== 'string' || !expected) {
    return false;
  }
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createCollectorServer({queue, token, allowedOrigins = []} = {}) {
  if (!queue) throw new Error('createCollectorServer requires a queue.');
  if (!token) throw new Error('createCollectorServer requires a pairing token.');
  const events = [];
  let release;
  const validRelease = value => typeof value === 'string' &&
    /^[a-f0-9]{64}$/.test(value);
  const codes = new Set(['connected', 'page-error', 'rejection',
    'prepare', 'staging', 'cached', 'loading', 'ready', 'cancelled',
    'prepare-failed', 'update-check', 'update-ready']);
  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    if (request.method === 'GET' && path === '/health') {
      return sendJson(response, 200, {schema: SCHEMA, enabled: true});
    }
    const origin = request.headers.origin;
    if (origin !== undefined &&
        !allowedOrigins.includes(origin)) {
      return sendJson(response, 403, {ok: false, code: 'forbidden-origin'});
    }
    // The token remains mandatory for data requests, including local CLI
    // clients without an Origin. Browser preflights never carry the token.
    if (origin !== undefined) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
      if (request.method === 'OPTIONS') {
        response.writeHead(204, {
          'Access-Control-Allow-Methods': 'GET, POST',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        });
        return response.end();
      }
    }
    const authorization = request.headers.authorization ?? '';
    const presented = authorization.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length) : '';
    if (!tokenMatches(presented, token)) {
      return sendJson(response, 401, {ok: false, code: 'unauthorized'});
    }
    response.setHeader('Cache-Control', 'no-store');
    const auth = {token: presented, origin};
    try {
      if (request.method === 'POST' && path === '/release') {
        // Agent-only notification. The browser still fetches its own sw.js.
        if (origin !== undefined) return sendJson(response, 403, {ok:false});
        const data = await readJson(request);
        if (!validRelease(data?.release) || Object.keys(data).length !== 1) {
          return sendJson(response, 400, {ok:false});
        }
        release = data.release;
        return sendJson(response, 200, {release});
      }
      if (request.method === 'GET' && path === '/debug') {
        if (origin !== undefined) return sendJson(response, 403, {ok:false});
        return sendJson(response, 200, {release, events});
      }
      if (request.method === 'POST' && path === '/debug') {
        const data = await readJson(request);
        if (!validRelease(data?.release) || !codes.has(data.code) ||
            !Number.isSafeInteger(data.ms) || data.ms < 0 ||
            data.ms > 86400000 || Object.keys(data).length !== 3) {
          return sendJson(response, 400, {ok:false});
        }
        events.push({...data, receivedAt:Date.now()});
        if (events.length > 256) events.shift();
        return sendJson(response, 201, {ok:true});
      }
      if (request.method === 'POST' && path === '/jobs') {
        const out = queue.enqueue(await readJson(request), auth);
        if (!out.ok) {
          return sendJson(response, out.code === 'unauthorized' ? 401 :
            out.code === 'forbidden-origin' ? 403 : 400, out);
        }
        return sendJson(response, 201, out.job);
      }
      if (request.method === 'GET' && path === '/jobs/next') {
        if (release) {
          response.setHeader('Access-Control-Expose-Headers', 'X-Tabrun-Release');
          response.setHeader('X-Tabrun-Release', release);
        }
        const out = queue.leaseNext(auth);
        if (!out) { response.writeHead(204); return response.end(); }
        return sendJson(response, 200, {job: out.job});
      }
      const renew = /^\/jobs\/([^/]+)\/lease\/renew$/.exec(path);
      if (request.method === 'POST' && renew) {
        const body = await readJson(request);
        if (typeof body?.leaseId !== "string") {
          return sendJson(response, 400, {ok: false, code: "invalid-lease-id"});
        }
        const out = queue.renewLease(decodeURIComponent(renew[1]),
          body.leaseId, auth);
        if (!out.ok) {
          return sendJson(response,
            out.code === 'unknown-job' ? 404 :
            out.code === 'lease-mismatch' || out.code === 'job-not-leased' ? 409 :
            out.code === 'unauthorized' ? 401 :
            out.code === 'forbidden-origin' ? 403 : 400, out);
        }
        return sendJson(response, 200, out);
      }
      if (request.method === 'POST' && path === '/results') {
        const out = queue.submitResult(await readJson(request), auth);
        if (!out.ok) {
          return sendJson(response,
            out.code === 'result-conflict' ? 409 :
            out.code === 'unauthorized' ? 401 :
            out.code === 'forbidden-origin' ? 403 : 400, out);
        }
        return sendJson(response, out.duplicate ? 200 : 201, out);
      }
      const cancel = /^\/jobs\/([^/]+)\/cancel$/.exec(path);
      if (request.method === 'POST' && cancel) {
        const out = queue.cancelJob(decodeURIComponent(cancel[1]), auth);
        if (!out.ok) return sendJson(response, out.code === 'unknown-job' ? 404 : 400, out);
        return sendJson(response, 200, out);
      }
      if (request.method === 'GET' && path === '/export') {
        return sendJson(response, 200, queue.exportState());
      }
      if (request.method === 'POST' && path === '/import') {
        const out = queue.importState(await readJson(request), auth);
        if (!out.ok) return sendJson(response, 400, out);
        return sendJson(response, 200, out);
      }
      return sendJson(response, 404, {ok: false, code: 'not-found'});
    } catch (error) {
      if (error.code === 'payload-too-large') {
        return sendJson(response, 413, {ok: false, code: 'payload-too-large'});
      }
      if (error.code === 'malformed-json') {
        return sendJson(response, 400, {ok: false, code: 'malformed-json'});
      }
      return sendJson(response, 500, {ok: false, code: 'internal-error'});
    }
  }
  return createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) sendJson(response, 500, {ok: false, code: 'internal-error'});
      else response.end();
    });
  });
}

// Starts a collector bound to loopback only. Refuses to start when disabled
// or when no pairing token is configured; the token is never logged.
export async function startCollector({
  enabled = false, port = 8797, host = '127.0.0.1', token, allowedOrigins = [],
  queueOptions = {},
} = {}) {
  if (!enabled) throw new Error('Benchmark collector is disabled.');
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error('Benchmark collector binds to loopback only.');
  }
  const pairingToken = token ?? process.env.WEBLLM_BENCH_TOKEN;
  if (!pairingToken) throw new Error('Benchmark collector requires a pairing token.');
  const queue = createQueue({token: pairingToken, allowedOrigins, ...queueOptions});
  const server = createCollectorServer({queue, token: pairingToken, allowedOrigins});
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  return {server, queue, token: pairingToken,
    baseUrl: `http://${host}:${server.address().port}`};
}

export function generatePairingToken() {
  return randomBytes(24).toString('base64url');
}
