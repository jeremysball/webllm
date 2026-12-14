import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {startCollector} from './server.mjs';

const token = process.env.WEBLLM_BENCH_TOKEN;
if (!token) throw new Error('Set WEBLLM_BENCH_TOKEN in the environment.');
const app = 'http://127.0.0.1:' + Number(process.env.PORT || 18774);
const port = Number(process.env.COLLECTOR_PORT || 8797);
const command = process.argv[2];
const options = {redirect:'error', signal:AbortSignal.timeout(10000)};
async function api(path, data) {
  const response = await fetch('http://127.0.0.1:' + port + path, {
    ...options, headers:{authorization:'Bearer ' + token,'content-type':'application/json'},
    method:data ? 'POST' : 'GET', body:JSON.stringify(data),
  });
  if (!response.ok) throw new Error('Collector status ' + response.status);
  return response.json();
}
if (command === 'serve') {
  await startCollector({enabled:true,token,port,allowedOrigins:[app]});
  console.log('Collector ready for ' + app);
} else if (command === 'logs') {
  console.log(JSON.stringify(await api('/debug'), null, 2));
} else if (command === 'push') {
  const {WEBLLM_BENCH_TOKEN: ignored, ...env} = process.env;
  execFileSync(process.execPath, ['build.mjs'], {stdio:'inherit', env});
  const shell = await readFile('public/index.bundled.html','utf8');
  const release = shell.match(/offline-release" content="([a-f0-9]{64})"/)?.[1];
  if (!release) throw new Error('Build has no release.');
  for (const [route,file] of [['','index.bundled.html'],['sw.js','sw.bundled.js']]) {
    const result = await fetch(app + '/wllama/' + route, {
      redirect:'error', signal:AbortSignal.timeout(10000),
    });
    const local = await readFile('public/' + file,'utf8');
    if (!result.ok || !local.includes(release) || await result.text() !== local) {
      throw new Error('Served build mismatch. No release announced.');
    }
  }
  console.log(await api('/release', {release}));
} else {
  throw new Error('Use serve, push or logs from the Tabrun checkout.');
}
