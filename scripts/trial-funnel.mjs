import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {createReadStream} from 'node:fs';
import {mkdtemp, readdir, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {extname, join} from 'node:path';
import {pathToFileURL} from 'node:url';

const mime = {
  '.html':'text/html; charset=utf-8',
  '.webmanifest':'application/manifest+json',
  '.js':'text/javascript; charset=utf-8',
  '.wasm':'application/wasm',
  '.woff2':'font/woff2',
  '.png':'image/png',
};

export function checkPort(config) {
  // Serve also lists private routes and foreground sessions. Never promote
  // an existing Serve route to the public internet.
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      /"8443"\s*:|:8443"/.test(JSON.stringify(config))) {
    throw Error('Cannot reserve HTTPS port 8443. Check tailscale serve status.');
  }
}

export async function staticTrial(root) {
  const files = new Map();
  for (const entry of await readdir(root, {recursive:true, withFileTypes:true})) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set('/wllama/' + path.slice(root.length + 1), path);
  }
  const server = createServer((req, res) => {
    if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end();
    const path = req.url.split('?')[0];
    if (path === '/' || path === '/wllama') {
      return res.writeHead(302, {Location:'/wllama/'}).end();
    }
    const file = files.get(['/wllama/', '/wllama/latest', '/wllama/latest/'].includes(path)
      ? '/wllama/index.html' : path);
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, {
      'Content-Type':mime[extname(file)] || 'text/plain; charset=utf-8',
      'Cross-Origin-Opener-Policy':'same-origin',
      'Cross-Origin-Embedder-Policy':'require-corp',
      'X-Content-Type-Options':'nosniff',
      'Cache-Control':'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    const stream = createReadStream(file);
    res.once('close', () => stream.destroy());
    stream.on('error', () => res.destroy()).pipe(res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function run() {
  const dir = await mkdtemp(join(tmpdir(), 'tabrun-trial-'));
  let server;
  try {
    const root = join(dir,'public');
    execFileSync(process.execPath, ['scripts/package-pages.mjs',root,'--trial-funnel'],
      {stdio:'inherit'});
    server = await staticTrial(root);
    const origin = 'http://127.0.0.1:' + server.address().port;
    const response = await fetch(origin + '/wllama/');
    if (!response.ok || !(await response.text()).includes('name="ink-glass-trial"')) {
      throw Error('Missing trial build');
    }
    checkPort(JSON.parse(execFileSync('tailscale', ['serve','status','--json'],
      {encoding:'utf8'})));
    // Foreground configuration expires with this child. No persistent
    // forwarding to a loopback port another process could reuse later.
    const funnel = spawn('tailscale', ['funnel','--https=8443',origin], {stdio:'inherit'});
    const stop = () => funnel.kill('SIGTERM');
    process.once('SIGINT',stop);
    process.once('SIGTERM',stop);
    const [code, signal] = await once(funnel,'exit');
    if (code && !signal) process.exitCode = code;
  } finally {
    server?.close();
    server?.closeAllConnections();
    await rm(dir,{recursive:true,force:true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
