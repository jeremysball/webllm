import {createServer} from 'node:http';
import {readFile,writeFile,rename} from 'node:fs/promises';
import {lanKey,open,seal,privateIPv4} from '../../public/lan-wire.js';
import {validDebugEvent, validRelease} from '../../public/debug-events.js';

const origin = process.env.TABRUN_ORIGIN || 'https://jeremysball.github.io';
const host = process.env.TABRUN_LAN_IP;
const port = 8798;
const command = process.argv[2];
const app = new URL(process.env.TABRUN_APP || 'https://jeremysball.github.io/webllm/');
if (app.origin !== origin || !(app.protocol === 'https:' ||
    app.hostname === '127.0.0.1')) throw new Error('Expected secure app origin');
const marker = process.env.TABRUN_RELEASE_FILE;
if (!marker) throw new Error('Set TABRUN_RELEASE_FILE outside the web root.');
if (command === 'notify') {
  // Only announce bytes that are already live at the configured PWA origin.
  const [shell,worker] = await Promise.all(['','sw.js'].map(async path=>{
    const res = await fetch(new URL(path,app),{redirect:'error',
      headers:{'cache-control':'no-cache'},signal:AbortSignal.timeout(12000)});
    if (!res.ok) throw new Error('Release unavailable');
    return res.text();
  }));
  const id = shell.match(/offline-release" content="([a-f0-9]{64})"/)?.[1];
  if (!validRelease(id) || !worker.startsWith('const release = "'+id+'";')) {
    throw new Error('App and worker disagree');
  }
  await writeFile(marker+'.tmp',id,{mode:0o600});
  await rename(marker+'.tmp',marker);
  console.log('Announced',id);
} else if (command === 'serve') {
  if (!privateIPv4(host || '')) throw new Error('Set TABRUN_LAN_IP to a private IPv4');
  const key = await lanKey(process.env.TABRUN_LAN_KEY || '');
  const token = process.env.WEBLLM_BENCH_TOKEN;
  if (!token) throw new Error('Collector token required');
  const observed = new Map();
  const server = createServer(async (req,res)=>{
    const end = (status,body='')=>res.writeHead(status).end(body);
    if (req.headers.host !== host+':'+port || req.headers.origin !== origin ||
        req.url !== '/v1/link') return end(403);
    res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Cache-Control','no-store');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods','POST');
      res.setHeader('Access-Control-Allow-Headers','Content-Type');
      return end(204);
    }
    if (req.method !== 'POST') return end(405);
    try {
      let body = '';
      for await (const chunk of req) {
        if (body.length + chunk.length > 1024) return end(413);
        body += chunk.toString('latin1');
      }
      const packet = await open(key,'tabrun-request',body);
      if (!packet || Object.keys(packet).length !== 2 ||
          !Object.hasOwn(packet,'time') || !Object.hasOwn(packet,'event')) return end(403);
      const {time,event} = packet;
      const now=Date.now();
      for (const [nonce,endTime] of observed) if (endTime<now) observed.delete(nonce);
      const nonce=body.slice(0,24);
      if (!Number.isSafeInteger(time) || Math.abs(time-now)>120000 ||
          observed.has(nonce) || observed.size>=2048) return end(403);
      observed.set(nonce,time+120000);
      if (event !== null) {
        if (!validDebugEvent(event)) return end(400);
        const r=await fetch('http://127.0.0.1:8797/debug',{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(3000),
          headers:{authorization:'Bearer '+token,'content-type':'application/json'},
          body:JSON.stringify(event),
        });
        await r.body.cancel();
        if (!r.ok) return end(400);
      }
      const id=await readFile(marker,'utf8').catch(()=>null);
      return end(200,await seal(key,'tabrun-reply:'+nonce,
        {release:validRelease(id)?id:null}));
    } catch { return end(403); }
  });
  server.requestTimeout=6000;
  server.maxConnections=32;
  server.listen(port,host,()=>console.log('LAN diagnostics on',host,port,origin));
} else throw new Error('Use serve or notify');
