import * as dns from 'node:dns';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http2, { connect as connectHttp2 } from 'node:http2';
import * as https from 'node:https';
import * as modules from 'node:module';
import * as net from 'node:net';
import { join } from 'node:path';
import * as tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import { antigravityStep, debugExecute, probeCdpStatus, renderError, waitForCdp } from 'parity:network-callers';

const loopback = '127.0.0.1';
const absentHost = 'omp-parity.invalid';
const marker = 'Run Bun: néedle';

function equal(label, actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
  return actual;
}

function errorFields(label, error, expected) {
  return equal(label, Object.fromEntries(Object.keys(expected).map(key =>
    [key, error?.[key]])), expected);
}

function thrown(label, call, expected) {
  try {
    call();
  } catch (error) {
    return errorFields(label, error, expected);
  }
  throw Error(`${label}: expected a synchronous error`);
}

async function rejected(label, pending, expected) {
  try {
    await pending;
  } catch (error) {
    return errorFields(label, error, expected);
  }
  throw Error(`${label}: expected a rejected promise`);
}

function unsupported(module, member) {
  return { name: 'Error', message: `node:${module}.${member} is not supported in the playground` };
}

async function bunSockets() {
  const shape = equal('Bun raw socket members', [typeof Bun.listen, typeof Bun.connect],
    ['undefined', 'undefined']);
  const debug = async params => {
    try {
      await debugExecute('gate-b-debug', params);
    } catch (error) {
      return equal(`debug ${params.action}`, { name: error.name, rendered: renderError(error) }, {
        name: 'ToolError',
        rendered: 'Debugging requires Linux mode. Switch to Linux mode to launch or attach a debugger.',
      });
    }
    throw Error(`debug ${params.action}: expected a tool error`);
  };
  const model = { id: 'gemini-3-pro', api: 'antigravity-acp', provider: 'antigravity-cli' };
  const context = { messages: [{ role: 'user', content: 'Offline socket capability check' }] };
  const endpoint = `http://${loopback}:0`;
  return {
    shape,
    debugLaunch: await debug({ action: 'launch', adapter: 'debugpy', program: 'fixture.py' }),
    debugAttach: await debug({ action: 'attach', adapter: 'debugpy', port: 0 }),
    cliProvider: await rejected('Antigravity CLI', antigravityStep(model, context, {
      apiKey: 'offline-fixture-key',
    }), {
      name: 'Error',
      message: 'Antigravity CLI requires Linux mode. Switch to Linux mode or choose another model provider.',
    }),
    cdpProbe: {
      status: equal('CDP returns unavailable endpoint', await probeCdpStatus(
        `${endpoint}/json/version`, { timeoutMs: 100 }), null),
      wait: await rejected('CDP wait reports unavailable endpoint', waitForCdp(endpoint, 100), {
        name: 'ToolError',
        message: 'Desktop browser attachment requires Linux mode. Switch to Linux mode to connect to its CDP port.',
      }),
    },
  };
}

async function collect(stream) {
  const parts = [];
  stream.on('data', chunk => parts.push(chunk));
  await once(stream, 'end');
  return Buffer.concat(parts).toString('utf8');
}

function close(server) {
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

async function echo(socket, input) {
  try {
    const response = collect(socket);
    socket.once('connect', () => socket.write(input));
    return await response;
  } finally {
    socket.destroy();
  }
}

async function virtualNet(root) {
  const received = [];
  function respond(socket) {
    socket.once('data', chunk => {
      const text = chunk.toString('utf8');
      received.push(text);
      socket.end(`echo: ${text}`);
    });
  }
  const tcp = net.createServer(respond);
  tcp.listen(0, loopback);
  await once(tcp, 'listening');
  const { address, family, port } = tcp.address();
  let stream;
  try {
    equal('virtual TCP address', [address, family, Number.isInteger(port) && port > 0],
      [loopback, 'IPv4', true]);
    stream = await echo(net.connect(port, loopback), marker);
  } finally {
    await close(tcp);
  }
  const closed = net.connect(port, loopback);
  const [refused] = await once(closed, 'error');
  const closedTcp = errorFields('closed virtual TCP listener', refused,
    { code: 'ECONNREFUSED', address: loopback });
  equal('refusal reports the allocated port', refused.port, port);

  const path = join(root, 'echo.sock');
  const unix = net.createServer(respond);
  unix.listen({ path });
  await once(unix, 'listening');
  let localSocket;
  try {
    equal('virtual socket path', unix.address(), path);
    localSocket = await echo(net.createConnection({ path }), 'VFS socket');
  } finally {
    await close(unix);
  }
  const [missing] = await once(net.createConnection({ path }), 'error');
  return {
    received: equal('data read by virtual listeners', received, [marker, 'VFS socket']),
    stream: equal('TCP response', stream, `echo: ${marker}`),
    localSocket: equal('VFS socket response', localSocket, 'echo: VFS socket'),
    closedTcp,
    closedLocal: errorFields('closed VFS socket', missing, { code: 'ENOENT' }),
  };
}

function addresses() {
  const inputs = [loopback, '::1', '2001:db8::7', '::ffff:c000:201', '::ffff:192.0.2.1',
    '256.0.0.1', '127.00.0.1', '[::1]', absentHost];
  return equal('IP address syntax without DNS', inputs.map(ip =>
    [ip, net.isIP(ip), net.isIPv6(ip)]), [
    [loopback, 4, false], ['::1', 6, true], ['2001:db8::7', 6, true],
    ['::ffff:c000:201', 6, true],
    ['::ffff:192.0.2.1', 0, false], ['256.0.0.1', 0, false],
    ['127.00.0.1', 0, false], ['[::1]', 0, false], [absentHost, 0, false],
  ]);
}

async function localDns() {
  const lookup = host => new Promise((resolve, reject) =>
    dns.lookup(host, (error, address, family) =>
      error ? reject(error) : resolve({ address, family })));
  const answer = { address: loopback, family: 4 };
  const noLookup = { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: absentHost };
  return {
    lookup: equal('localhost callback lookup', await lookup('localhost'), answer),
    promises: equal('localhost promise lookup', await dns.promises.lookup('localhost'), answer),
    unknown: await rejected('non-local lookup', lookup(absentHost), noLookup),
    unknownPromise: await rejected('non-local promise lookup',
      dns.promises.lookup(absentHost), noLookup),
    resolve: thrown('DNS resolution', () => dns.resolve('localhost', () => {}),
      unsupported('dns', 'resolve')),
  };
}

async function browserHttps() {
  const agent = new https.Agent({ keepAlive: true, minVersion: 'TLSv1.3' });
  try {
    const controller = new AbortController();
    const request = https.request(`https://${loopback}/verify?phase=offline`, {
      agent, signal: controller.signal, method: 'POST', headers: { 'x-parity': marker },
    });
    const error = once(request, 'error');
    // The request is never ended: no DNS, fetch or wire traffic can start.
    controller.abort();
    const [aborted] = await error;
    return {
      request: equal('HTTPS request metadata', [request.protocol, request.method,
        request.path, request.getHeader('x-parity')],
      ['https:', 'POST', '/verify?phase=offline', marker]),
      abort: errorFields('HTTPS request abort', aborted, { name: 'AbortError', code: 'ABORT_ERR' }),
      badProtocol: thrown('HTTPS rejects HTTP scheme', () => https.request(`http://${loopback}`),
        { name: 'TypeError', code: 'ERR_INVALID_PROTOCOL' }),
      // The facade can be constructed, but has no Node Agent socket/pool API.
      agentSocket: thrown('HTTPS Agent socket creation', () => agent.createConnection({ host: loopback }),
        { name: 'TypeError' }),
    };
  } finally {
    agent.destroy();
  }
}

function unsupportedProtocols() {
  const origin = `https://${loopback}:0`;
  return {
    http2: thrown('HTTP/2 connect (named)', () => connectHttp2(origin), unsupported('http2', 'connect')),
    http2Default: thrown('HTTP/2 connect (default)', () => http2.connect(origin),
      unsupported('http2', 'connect')),
    tls: thrown('TLS connect', () => tls.connect({ host: loopback, port: 0 }),
      unsupported('tls', 'connect')),
    tlsSocket: thrown('TLS socket', () => new tls.TLSSocket(new net.Socket()),
      unsupported('tls', 'TLSSocket')),
    tlsCiphers: equal('TLS cipher defaults', typeof tls.DEFAULT_CIPHERS, 'undefined'),
    tlsCertificates: thrown('TLS certificate lookup', () => tls.getCACertificates('default'),
      { name: 'TypeError' }),
  };
}

async function which(root) {
  const name = 'omp-parity-executable';
  const path = join(root, name);
  writeFileSync(path, '#!/bin/sh\nexit 0\n');
  chmodSync(path, 0o700);
  const shell = (await Bun.$`which ${name}`.env({ PATH: root }).quiet().text()).trim();
  equal('shell sees the planted executable', shell, path);
  return {
    vfsLookup: shell.slice(root.length + 1),
    which: equal('Bun.which VFS PATH lookup unavailable', Bun.which(name, { PATH: root }), null),
    absolute: equal('Bun.which absolute executable lookup unavailable', Bun.which(path), null),
  };
}

async function loader(root) {
  const esm = join(root, 'probe.mjs');
  const cjs = join(root, 'probe.cjs');
  const missing = join(root, 'missing.mjs');
  const addon = join(root, 'native.node');
  writeFileSync(esm, 'export const add = (a, b) => a + b;');
  writeFileSync(cjs, 'module.exports = { join: (a, b) => `${a}:${b}` };');
  writeFileSync(addon, 'VFS file, not a native addon');

  const anchored = modules.createRequire(pathToFileURL(join(root, 'entry.cjs')).href);
  const relative = './probe.cjs';
  const imported = await import(pathToFileURL(esm).href);
  const nativeAddonError = {
    code: 'ERR_DLOPEN_FAILED',
    message: `Cannot load native addon ${addon}: .node files are not supported in the playground`,
  };
  return {
    imported: equal('dynamic VFS ESM export', imported.add(19, 23), 42),
    required: equal('dynamic VFS CJS export', require(cjs).join('left', 'right'), 'left:right'),
    relative: equal('anchored createRequire VFS export', anchored(relative).join('top', 'bottom'),
      'top:bottom'),
    builtins: equal('builtin classification', ['node:fs', 'net', relative, 'node:omp-parity']
      .map(name => modules.isBuiltin(name)), [true, true, false, false]),
    missingImport: await rejected('missing dynamic ESM', import(pathToFileURL(missing).href)
      .catch(error => {
        equal('missing VFS source', error.message.split('\n').at(-1),
          `  Not found: ${missing.slice(1)}`);
        throw error;
      }), { name: 'TypeError' }),
    missingRequire: thrown('missing CJS', () => anchored('./missing.cjs'),
      { name: 'ResolveMessage', code: 'MODULE_NOT_FOUND' }),
    nativeAddon: thrown('native addon through global require', () => require(addon),
      nativeAddonError).code,
    anchoredNativeAddon: thrown('native addon through createRequire', () => anchored('./native.node'),
      nativeAddonError).code,
    unsupportedResolver: thrown('Node module resolver hook',
      () => modules.default._resolveFilename('node:fs'),
      unsupported('module', '_resolveFilename')),
  };
}

export async function platformNetwork() {
  const root = mkdtempSync(join(process.cwd(), 'platform-network-'));
  try {
    return {
      bunSockets: await bunSockets(),
      net: await virtualNet(root),
      ip: addresses(),
      dns: await localDns(),
      https: await browserHttps(),
      otherProtocols: unsupportedProtocols(),
      which: await which(root),
      loader: await loader(root),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
