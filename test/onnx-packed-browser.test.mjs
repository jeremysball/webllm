import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {packedGitHubRef} from '../public/onnx-source.js';

const version = 'fixture';
const projection = 'model.a.weight';
const q4 = projection + '.q4';
const common = 'tokenizer.json';
const packed = Buffer.from('88888888888888888888888888888888003c', 'hex');
const rangedFile = 'large.bin';
const rangeSize = 4 * 1024 * 1024;
const ranged = Buffer.alloc(rangeSize + 1, 123);
ranged[rangeSize] = 42;
const shared = Buffer.from('{} ');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = {schema: 1, version, checkpoint: 'test', files: [
  {path: q4, bytes: packed.length, sha256: sha(packed), kind: 'projection'},
  {path: common, bytes: shared.length, sha256: sha(shared), kind: 'common'},
  {path: rangedFile, bytes:ranged.length, sha256:sha(ranged), kind:'common'},
], total: packed.length + shared.length + ranged.length};
const layout = {weights: {[projection]: [1, 32, sha(packed)]}};
const parts = Array.from(shared, (byte, i) => ({
  path: common + '.part-0' + (i + 1), bytes: 1,
  sha256: sha(Buffer.from([byte])),
}));
const transport = {schema:1, version, split:[{
  path:common, bytes:shared.length, sha256:sha(shared), parts,
}]};
const fixtures = {'k2-packed-manifest.json': manifest,
  'k2-packed-transport.json': transport, 'layout.json': layout};
const provider = 'https://raw.githubusercontent.com/jeremysball/' +
  'webllm-int4-assets/' + packedGitHubRef + '/' + version + '/';

test('Commit-pinned GitHub preparation works without the app origin',
  {timeout: 45000}, async t => {
    const script = (await build({
      format: 'esm', write: false, bundle: true, stdin: {
        resolveDir: process.cwd(), contents: `
          import {stageInt4} from './public/onnx-int4-source.js';
          import {publicPackedSource} from './public/onnx-packed-source.js';
          window.runRange = async directory => {
            try {
              const signal = new AbortController().signal;
              const source = await publicPackedSource({id:'public',packedDirectory:directory},signal);
              const body = new Uint8Array(await (await source.open('large.bin',signal)).arrayBuffer());
              return {ok:true, bytes:body.length, last:body.at(-1)};
            } catch(error) { return {ok:false,error:error.message}; }
          };
          window.run = async (directory, conversion=false) => {
            const status=[], events=[], legacy=[];
            try {
              const source={id:'public', packedDirectory:directory,
                allowConversion:conversion, async open(path) {
                  legacy.push(path);
                  const bytes = path==='tokenizer.json'? [123,125,32]:
                    new Array(64).fill(0);
                  return new Response(new Uint8Array(bytes));
                }};
              const read=await stageInt4(source,
                [{path:'model.a.weight',bytes:64},
                 {path:'tokenizer.json',bytes:3}],
                value=>status.push(value), e=>events.push(e),
                new AbortController().signal);
              const weight=(await read('model.a.weight.q4')).arrayBuffer();
              return {ok:true,bytes:Array.from(new Uint8Array(await weight)),
                status,events,legacy};
            } catch(error) {
              return {ok:false,error:error.message,status,events,legacy};
            }
          };
        `,
      },
      plugins: [{name: 'tiny-verified-checkpoint', setup(b) {
        b.onResolve({filter: /(layout|k2-packed-manifest|k2-packed-transport)\.json$/}, a => ({
          path: a.path.split('/').at(-1), namespace: 'fixture',
        }));
        b.onLoad({filter: /.*/, namespace: 'fixture'}, a => ({
          contents: JSON.stringify(fixtures[a.path]), loader: 'json',
        }));
      }}],
    })).outputFiles[0].text;
    let hostAvailable = true;
    let appRequests = [];
    const server = createServer((req, res) => {
      appRequests.push(req.url);
      if (!hostAvailable) return res.destroy();
      res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      if (req.url === '/') return res.writeHead(200, {
        'Content-Type': 'text/html',
      }).end('<script type="module" src="/script.js"></script>');
      if (req.url === '/script.js') return res.writeHead(200, {
        'Content-Type': 'text/javascript',
      }).end(script);
      res.writeHead(404).end();
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const browser = await chromium.launch({
      executablePath: '/usr/bin/chromium', args: ['--no-sandbox'],
    });
    t.after(() => browser.close());
    const url = 'http://127.0.0.1:' + server.address().port;
    const cases = ['good', 'badcommon', 'badprojection', 'badassembly',
      'badmanifest', 'badtransport', 'alteredmetadata', 'missing', 'notpublished',
      'unconfigured', 'redirect', 'conversion', 'rangegood', 'rangewrong',
      'rangefull'];
    for (const scenario of cases) {
      hostAvailable = true;
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const providerRequests = [];
      const ranges = [];
      if (scenario === 'badassembly') {
        await page.addInitScript(length => {
          const digest = crypto.subtle.digest.bind(crypto.subtle);
          crypto.subtle.digest = (algorithm, bytes) => bytes.byteLength === length ?
            Promise.resolve(new ArrayBuffer(32)) : digest(algorithm, bytes);
        }, shared.length);
      }
      await page.route(provider + '**', route => {
        const name = new URL(route.request().url()).pathname.split('/').at(-1);
        providerRequests.push(name);
        let body;
        let status = 200;
        const headers = {'Access-Control-Allow-Origin': '*'};
        if (name === 'manifest.json') {
          body = JSON.stringify(scenario === 'badmanifest' ?
            {...manifest,version:'wrong'} : manifest);
          if (scenario === 'alteredmetadata') body += ' ';
          if (scenario === 'notpublished') status = 404;
          if (scenario === 'redirect') {
            status = 302;
            headers.Location = url + '/unexpected-redirect';
          }
        } else if (name === 'transport.json') {
          body = JSON.stringify(scenario === 'badtransport' ?
            {...transport,version:'wrong'} : transport) + '\n';
        } else if (parts.some(part => part.path === name)) {
          const i = parts.findIndex(part => part.path === name);
          body = Buffer.from([scenario === 'badcommon' && i === 1 ?
            0 : shared[i]]);

        } else if (name === rangedFile) {
          const range = route.request().headers().range;
          ranges.push(range);
          if (scenario === 'rangegood' && ranges.length === 1) {
            return route.abort('connectionreset');
          }
          const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range);
          body = Buffer.from(ranged.subarray(Number(start), Number(end) + 1));
          if (scenario === 'rangewrong') body[0] ^= 1;
          status = scenario === 'rangefull' ? 200 : 206;
        } else if (name === q4) {
          body = Buffer.from(packed);
          if (scenario === 'badprojection') body[0] ^= 1;
          if (scenario === 'missing') status = 404;
        } else {
          status = 404;
        }
        return route.fulfill({status, headers, body});
      });
      await page.goto(url);
      await page.waitForFunction(() => !!window.run);
      await page.waitForLoadState('networkidle');
      assert.equal(await page.evaluate(() => crossOriginIsolated), true);
      hostAvailable = false;
      appRequests = [];
      if (scenario.startsWith('range')) {
        const result = await page.evaluate(url => runRange(url), provider);
        const first = 'bytes=0-' + (rangeSize-1);
        const last = 'bytes=' + rangeSize + '-' + rangeSize;
        if (scenario === 'rangegood') {
          assert.deepEqual(result,{ok:true,bytes:ranged.length,last:42});
          assert.deepEqual(ranges,[first,first,last]);
        } else {
          assert.equal(result.ok,false,JSON.stringify(result));
          assert.match(result.error,scenario === 'rangefull' ?
            /unexpected range/ : /ranged INT4 integrity/);
          assert.deepEqual(ranges,scenario === 'rangefull' ? [first] : [first,last]);
        }
        assert.deepEqual(appRequests,[]);
        await ctx.close();
        continue;
      }
      const directory = scenario === 'unconfigured' ? '' : provider;
      const result = await page.evaluate(([d, convert]) => run(d, convert),
        [directory, scenario === 'conversion']);
      if (scenario === 'good') {
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.deepEqual(result.bytes, [...packed]);
        assert.deepEqual(result.legacy, []);
        assert.deepEqual(providerRequests,
          ['manifest.json', 'transport.json', ...parts.map(x=>x.path), q4]);
        // Prove completed cache wins even when the new mirror is invalid
        // and the connection is fully offline.
        await ctx.setOffline(true);
        const saved = await page.evaluate(() => run(''));
        assert.equal(saved.ok, true, JSON.stringify(saved));
        assert.deepEqual(saved.legacy, []);
        assert.equal(providerRequests.length, 6);
      } else if (scenario === 'conversion') {
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.deepEqual(result.legacy, [common, projection]);
        assert.equal(providerRequests.length, 0);
      } else {
        assert.equal(result.ok, false, JSON.stringify(result));
        assert.deepEqual(result.legacy, []);
        const error = {
          badmanifest: /manifest.*does not match/,
          badtransport: /transport.*does not match/,
          alteredmetadata: /manifest.*does not match/,
          badassembly: /Reconstructed INT4 integrity check failed/,
          notpublished: /HTTP 404/,
          missing: /HTTP 404|integrity/,
          redirect: /could not.*manifest/i,
          unconfigured: /pinned GitHub directory/,
        }[scenario] ?? /integrity/;
        assert.match(result.error, error, scenario);
      }
      assert.deepEqual(appRequests, [], scenario + ' contacted the app');
      await ctx.close();
    }
  });
