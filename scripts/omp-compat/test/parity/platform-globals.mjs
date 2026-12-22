import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const utf8 = new TextEncoder();
const text = new TextDecoder();
const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const sha512_256 = '53048e2681941ef99b2e29b76b4c7dabe4c2d0c634fc6d46e0e2f13107e7af23';
const zipText = 'OMP é 猫\n'.repeat(4);
const gzip = '1f8b0800000000000003f3f70d5038bc52e179cf6a2e7f424c007d0b0ab72c000000';
const deflate = 'f3f70d5038bc52e179cf6a2e7f424c00';
const zstd = '28b52ffd202c8d0000584f4d5020c3a920e78cab0a01001e8b17';
const brotli = '1b2b00f81d09764ce403cd3797fa8931755582284065d3f07914150134acec01';
const zlibFrame = '789cf3f70d5038bc52e179cf6a2e7f424c00a4c31301';
const line = '\x1b[31m猫👩‍💻é\x1b[39m';
const filePath = '/workspace/café #%5C\\\t\n';
const encodedPath = 'file:///workspace/caf%C3%A9%20%23%255C%5C%09%0A';
const v4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const v7 = /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

const manifestKey = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQD14hTYMtU3F42wheAeMZ/gS7xH
/I8hBcvvz6lj7wI/Aq0usd4PpygenVUqDuKRYBT7OpfjESoe8gIgxMk6WL1oLUxk
tgZrd7oi9LUrhaAQEtp9Lh5d4aP/TnOR4Nu7GVoloAWJmqCNYQjP6sZtw/iybCnS
M6ewI/a0U0XleOj8YwIDAQAB
-----END PUBLIC KEY-----`;
const manifestSignature = 'N1h0U/CudQqCjsjjM2Kq+c2UP7xPf+O6SSBet4NRUWyu3Z3QRoiVXU6U+t9l1kI6oXgEgE0OAfpmzb6C08b4KIT6rz9f/ml8Y0Cv0d5vI1gJ11cdG88kQj5sNw9WpkR0Po7i4deslcV9Y8ftlmZYyDFcMu+40l6dMR1bfmD9B5g=';
const hex = value => Buffer.from(value).toString('hex');
const bytes = value => Buffer.from(value, 'hex');

async function errorFrom(operation) {
  try {
    await operation();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return [error.name, error.code ?? null, error.message];
  }
  return ['unexpected success'];
}

async function bunText(check) {
  await check('global:Bun#stringWidth', () => Bun.stringWidth(line), 5);
  await check('global:Bun#stripANSI', () => Bun.stripANSI(line), '猫👩‍💻é');
  await check('global:Bun#wrapAnsi', () => Bun.wrapAnsi(line, 4, { hard: true }),
    '\x1b[31m猫👩‍💻\x1b[39m\n\x1b[31mé\x1b[39m');
  await check('global:Bun#color', () => [
    Bun.color('rebeccapurple', '[rgb]'), Bun.color('#4fa1c9', 'ansi-16m'),
  ], [[102, 51, 153], '\x1b[38;2;79;161;201m']);
  await check('global:Bun#escapeHTML', () => Bun.escapeHTML(`<img x="<&'>">`),
    '&lt;img x=&quot;&lt;&amp;&#x27;&gt;&quot;&gt;');
  await check('global:Bun#inspect', () => Bun.inspect({ ok: true }, { compact: true }), '{ ok: true }');
  await check('global:Bun#deepEquals', () => [
    Bun.deepEquals(new Map([[1, { x: [7, 8] }]]), new Map([[1, { x: [7, 8] }]])),
    Bun.deepEquals(new Map([[1, { x: [7, 8] }]]), new Map([[1, { x: [8, 7] }]])),
  ], [true, false]);
  await check('global:Bun#pathToFileURL', () => Bun.pathToFileURL(filePath).href,
    encodedPath);
  await check('global:Bun#fileURLToPath', async () => [
    Bun.fileURLToPath(encodedPath),
    await errorFrom(() => Bun.fileURLToPath('file://remote/repo/file')),
  ], [filePath, ['TypeError', 'ERR_INVALID_FILE_URL_HOST', 'Expected a local file URL']]);
  await check('global:Bun#concatArrayBuffers', () => {
    const source = Uint8Array.of(10, 20, 30, 40);
    return [...Bun.concatArrayBuffers([new DataView(source.buffer, 1, 2), source], 4, true)];
  }, [20, 30, 10, 20]);
  await check('global:Bun#readableStreamToText', () => Bun.readableStreamToText(
    new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(0xf0, 0x9f));
        controller.enqueue(Uint8Array.of(0x98, 0x80));
        controller.close();
      },
    }),
  ), '😀');
}

async function bunHash(check) {
  await check('global:Bun#CryptoHasher', () => new Bun.CryptoHasher('sha256')
    .update('a').update(Uint8Array.of(7, 98, 99, 8).subarray(1, 3)).digest('hex'), sha256);
  await check('global:Bun#SHA256', () => {
    const output = new Uint8Array(36).fill(255);
    const target = new DataView(output.buffer, 2, 33);
    const digest = new Bun.SHA256().update('abc').digest(target);
    return [digest === target, hex(output)];
  }, [true, `ffff${sha256}ffff`]);
  await check('global:Bun#SHA1', () => Bun.SHA1.hash('abc', 'hex'),
    'a9993e364706816aba3e25717850c26c9cd0d89d');
  await check('global:Bun#sha', () => Bun.sha('abc', 'hex'), sha512_256);
  await check('global:Bun#hash', () => [Bun.hash('abc').toString(16),
    Bun.hash('abcd') !== Bun.hash('abc')], ['2a4f1d7cb516c72', true]);
  await check('global:Bun#randomUUIDv5', () => Bun.randomUUIDv5('www.example.com', 'DNS'),
    '2ed6657d-e927-568b-95e1-2665a8aea6a2');
  await check('global:Bun#randomUUIDv7', () => {
    const a = Bun.randomUUIDv7();
    const b = Bun.randomUUIDv7();
    return [v7.test(a), v7.test(b), a < b];
  }, [true, true, true]);
}

async function bunFormats(check) {
  await check('global:Bun#JSON5', () => Bun.JSON5.parse("{token: '+猫', retries: 2,}"),
    { token: '+猫', retries: 2 });
  await check('global:Bun#JSONL', () => Bun.JSONL.parse('{"x":7}\n{"x":"猫"}\n'),
    [{ x: 7 }, { x: '猫' }]);
  await check('global:Bun#TOML', () => Bun.TOML.parse('[model]\nname = "猫"\n'),
    { model: { name: '猫' } });
  await check('global:Bun#YAML', () => Bun.YAML.parse('items:\n  - café\n  - 猫\n'),
    { items: ['café', '猫'] });
  await check('bun#TOML', () => require('bun').TOML.parse('host = "localhost"'),
    { host: 'localhost' });
  await check('bun#YAML', () => require('bun').YAML.parse('valid: [2, 3]'),
    { valid: [2, 3] });
  await check('bun#JSONC', () => require('bun').JSONC.parse('{"key":2, // comment\n}'),
    { key: 2 });
  await check('global:Bun#XML', () => Bun.XML.parse(
    utf8.encode('<x v="7">été</x>'), { compact: false },
  ), { name: 'x', attributes: { v: '7' }, children: ['été'] });
  await check('global:Bun#Cookie', () => {
    const { value, path, secure } = Bun.Cookie.parse('pid=omp; Path=/work; Secure');
    return [value, path, secure];
  }, ['omp', '/work', true]);
  await check('bun#Cookie', () => require('bun').Cookie.parse('topic=alpha%20beta').value,
    'alpha%20beta');
  await check('bun#CookieMap', () => {
    const cookies = new (require('bun').CookieMap)('a=1; b=two');
    return [cookies.get('a'), cookies.get('b')];
  }, ['1', 'two']);
  await check('global:Bun#Glob', async () => {
    const match = new Bun.Glob('src/**/*.{ts,tsx}');
    const scanned = await Array.fromAsync(new Bun.Glob('parity.*').scan({
      cwd: '/fixtures', absolute: true,
    }));
    return [match.match('src/main.ts'), match.match('src/components/猫.tsx'),
      match.match('src/main.test.js'), scanned];
  }, [true, true, false, ['/fixtures/parity.js']]);
  await check('bun#Glob', () => {
    const { Glob } = require('bun');
    return [...new Glob('**/*.js').scanSync('/fixtures')];
  }, ['parity.js']);
  await check('global:Bun#semver', () => [
    Bun.semver.order('19.4.11', '19.4.10'), Bun.semver.satisfies('19.4.11', '^19.4.0'),
    Bun.semver.satisfies('20.0.0', '^19.4.0'),
  ], [1, true, false]);
  await check('global:Bun#Transpiler', () => {
    const transpiler = new Bun.Transpiler({ loader: 'ts' });
    const output = transpiler.transformSync('const seed: number = 7; return seed * 6;');
    return new Function(output)();
  }, 42);
  await check('global:Bun#sleep', async () => {
    const order = [];
    const woke = Bun.sleep(0).then(() => order.push('timer'));
    await Promise.resolve().then(() => order.push('microtask'));
    await woke;
    return order;
  }, ['microtask', 'timer']);
  await check('global:Bun#sleepSync', () => {
    const start = performance.now();
    Bun.sleepSync(4);
    return performance.now() - start >= 3;
  }, true);
}

async function codecs(check) {
  const zlib = require('node:zlib');
  await check('global:Bun#gzipSync', () => {
    const compressed = Bun.gzipSync(zipText);
    return [hex(compressed.subarray(0, 3)), text.decode(zlib.gunzipSync(compressed))];
  }, ['1f8b08', zipText]);
  await check('global:Bun#gunzipSync', () => text.decode(Bun.gunzipSync(bytes(gzip))), zipText);
  await check('global:Bun#deflateSync', () => text.decode(zlib.inflateRawSync(Bun.deflateSync(zipText))), zipText);
  await check('global:Bun#inflateSync', () => text.decode(Bun.inflateSync(bytes(deflate))), zipText);
  await check('global:Bun#zstdCompress', async () => {
    const compressed = await Bun.zstdCompress(zipText);
    return [hex(compressed.subarray(0, 4)), text.decode(zlib.zstdDecompressSync(compressed))];
  }, ['28b52ffd', zipText]);
  await check('global:Bun#zstdDecompress', async () => text.decode(await Bun.zstdDecompress(bytes(zstd))), zipText);
  await check('global:Bun#zstdDecompressSync', () => text.decode(Bun.zstdDecompressSync(bytes(zstd))), zipText);
  await check('node:zlib#gunzipSync', () => text.decode(zlib.gunzipSync(bytes(gzip))), zipText);
  await check('node:zlib#zstdDecompressSync', () => text.decode(zlib.zstdDecompressSync(bytes(zstd))), zipText);
  await check('node:zlib#brotliDecompressSync', () => text.decode(zlib.brotliDecompressSync(bytes(brotli))), zipText);
  await check('node:zlib#inflateSync', () => text.decode(zlib.inflateSync(bytes(zlibFrame))), zipText);
  await check('node:zlib#gzip', async () => {
    const output = await new Promise((resolve, reject) => {
      zlib.gzip(zipText, (err, value) => err ? reject(err) : resolve(value));
    });
    return [hex(output.subarray(0, 3)), text.decode(Bun.gunzipSync(output))];
  }, ['1f8b08', zipText]);
  await check('node:zlib#*', async () => {
    const { promisify } = require('node:util');
    const payload = bytes(gzip);
    const unpacked = await promisify(zlib.gunzip)(payload);
    const repacked = await promisify(zlib.gzip)(unpacked);
    return [unpacked.toString(), zlib.gunzipSync(repacked).toString()];
  }, [zipText, zipText]);
  for (const [method, frame] of [
    ['createBrotliDecompress', brotli], ['createGunzip', gzip],
    ['createInflate', zlibFrame], ['createZstdDecompress', zstd],
  ]) {
    await check(`node:zlib#${method}`, async () => {
      const stream = zlib[method]();
      const input = bytes(frame);
      stream.write(input.subarray(0, 8));
      stream.end(input.subarray(8));
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      return Buffer.concat(chunks).toString();
    }, zipText);
  }
  await check('node:zlib#createGzip', async () => {
    const stream = zlib.createGzip();
    stream.write(Buffer.from('OMP '));
    stream.end(Buffer.from('é 猫\\n'.repeat(2)));
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return text.decode(Bun.gunzipSync(Buffer.concat(chunks)));
  }, 'OMP é 猫\\né 猫\\n');
}

async function nodeCrypto(check) {
  const crypto = require('node:crypto');
  await check('node:crypto#hkdfSync', () => hex(crypto.hkdfSync('sha256',
    Buffer.alloc(22, 0x0b), bytes('000102030405060708090a0b0c'), bytes('f0f1f2f3f4f5f6f7f8f9'), 42,
  )), '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
  await check('node:crypto#pbkdf2Sync', () => hex(crypto.pbkdf2Sync('password', 'salt', 2, 32, 'sha256')),
    'ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43');
  await check('node:crypto#verify', () => {
    const signature = Buffer.from(manifestSignature, 'base64');
    return [
      crypto.verify('sha256', Buffer.from('OMP manifest'), manifestKey, signature),
      crypto.verify('sha256', Buffer.from('altered manifest'), manifestKey, signature),
    ];
  }, [true, false]);
  const key = Buffer.alloc(32);
  const iv = Buffer.alloc(12);
  const aad = Buffer.from('omp');
  const tag = 'fcbef82424444d9e1f09daccc5010f59';
  const ciphertext = '292beb';
  await check('node:crypto#createCipheriv', () => {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv).setAAD(aad);
    return [hex(Buffer.concat([cipher.update('猫'), cipher.final()])), hex(cipher.getAuthTag())];
  }, [ciphertext, tag]);
  await check('node:crypto#createDecipheriv', async () => {
    const decrypt = authTag => {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(bytes(authTag));
      return Buffer.concat([decipher.update(bytes(ciphertext)), decipher.final()]).toString();
    };
    const tampered = await errorFrom(() => decrypt(`00${tag.slice(2)}`));
    return [decrypt(tag), tampered[0]];
  }, ['猫', 'Error']);
  await check('node:crypto#timingSafeEqual', () => [
    crypto.timingSafeEqual(bytes('01ff'), bytes('01ff')),
    crypto.timingSafeEqual(bytes('01ff'), bytes('0100')),
  ], [true, false]);
  await check('node:crypto#randomBytes', () => {
    const a = crypto.randomBytes(24);
    const b = crypto.randomBytes(24);
    return [a.length, b.length, !a.equals(b)];
  }, [24, 24, true]);
  await check('node:crypto#randomUUID', () => {
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    return [v4.test(a), v4.test(b), a !== b];
  }, [true, true, true]);
  await check('node:crypto#*', () => {
    const device = crypto.randomUUID().replaceAll('-', '');
    const identity = crypto.randomBytes(32).toString('hex');
    const signature = Buffer.from(manifestSignature, 'base64');
    return [
      /^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/.test(device),
      /^[\da-f]{64}$/.test(identity),
      crypto.verify('sha256', Buffer.from('OMP manifest'), manifestKey, signature),
      crypto.verify('sha256', Buffer.from('altered manifest'), manifestKey, signature),
    ];
  }, [true, true, true, false]);
}

function sink() {
  let content = '';
  const { Writable } = require('node:stream');
  const stream = new Writable({
    write(chunk, _encoding, done) {
      content += chunk.toString();
      done();
    },
  });
  return { stream, read: () => content };
}

async function nodeIO(check) {
  await check('node:console#Console', () => {
    const stdout = sink();
    const stderr = sink();
    const { Console } = require('node:console');
    const console = new Console({ stdout: stdout.stream, stderr: stderr.stream, colorMode: false });
    console.table([{ name: '猫', count: 7 }]);
    console.error('count=%d', 7);
    return [stdout.read(), stderr.read()];
  }, [
    '┌─────────┬──────┬───────┐\n│ (index) │ name │ count │\n' +
    "├─────────┼──────┼───────┤\n│    0    │ '猫' │   7   │\n└─────────┴──────┴───────┘\n",
    'count=7\n',
  ]);
  const { pipeline, Readable, Transform } = require('node:stream');
  const promisePipeline = require('node:stream/promises').pipeline;
  const upper = () => new Transform({
    transform(chunk, _encoding, done) { done(null, chunk.toString().toUpperCase()); },
  });
  await check('node:stream#pipeline', async () => {
    const destination = sink();
    await new Promise((resolve, reject) => {
      pipeline(Readable.from(['cia', 'o 猫']), upper(), destination.stream,
        error => error ? reject(error) : resolve());
    });
    return destination.read();
  }, 'CIAO 猫');
  await check('node:stream/promises#pipeline', async () => {
    const destination = sink();
    await promisePipeline(Readable.from(['été', ' 🧪']), upper(), destination.stream);
    return destination.read();
  }, 'ÉTÉ 🧪');
  await check('node:stream#Readable', async () => {
    const chunks = [];
    for await (const item of Readable.from([7, 9])) chunks.push(item);
    return chunks;
  }, [7, 9]);
  await check('node:stream#Transform', async () => {
    const transform = upper();
    transform.end('tui');
    const chunks = [];
    for await (const item of transform) chunks.push(item.toString());
    return chunks.join('');
  }, 'TUI');
  await check('node:stream#Writable', async () => {
    const destination = sink();
    await new Promise(resolve => destination.stream.end('capture 🧪', resolve));
    return destination.read();
  }, 'capture 🧪');
  await check('node:stream#*', async () => {
    const { Writable } = require('node:stream');
    const { stream, read } = sink();
    const writer = Writable.toWeb(stream).getWriter();
    await writer.write(utf8.encode('stdio 猫'));
    await writer.close();
    const decoded = Readable.from([bytes(gzip)]).pipe(require('node:zlib').createGunzip());
    return [read(), await new Response(Readable.toWeb(decoded)).text()];
  }, ['stdio 猫', zipText]);
  await check('node:buffer#Buffer', () => {
    const value = Buffer.from('猫');
    return [value.toString('hex'), value.subarray(1).toString('base64')];
  }, ['e78cab', 'jKs=']);
}

async function nodeCore(check) {
  const path = require('node:path');
  const url = require('node:url');
  await check('node:path#join', () => path.join('/workspace', 'src', '../猫.ts'), '/workspace/猫.ts');
  await check('node:path#relative', () => path.relative('/workspace/src', '/workspace/assets/猫'), '../assets/猫');
  await check('node:path#basename', () => path.basename('/crew/猫.md', '.md'), '猫');
  await check('node:path#dirname', () => path.dirname('/crew/猫.md'), '/crew');
  await check('node:path#extname', () => [path.extname('/crew/猫.md'), path.extname('.profile')], ['.md', '']);
  await check('node:path#isAbsolute', () => [path.isAbsolute('/crew/猫.md'), path.isAbsolute('crew/猫.md')], [true, false]);
  await check('node:path#normalize', () => path.normalize('/workspace//a/../猫/.'), '/workspace/猫');
  await check('node:path#parse', () => path.parse('/workspace/猫.md'), {
    root: '/', dir: '/workspace', base: '猫.md', ext: '.md', name: '猫',
  });
  await check('node:path#resolve', () => path.resolve('/workspace/a', '../b', '猫.md'), '/workspace/b/猫.md');
  await check('node:path#posix', () => path.posix.basename('/workspace/a\\b.md'), 'a\\b.md');
  await check('node:path#win32', () => [
    path.win32.isAbsolute('C:\\repo\\file'),
    path.win32.parse('C:\\tools\\node_repl.exe').name,
    path.win32.basename('C:\\tools\\typescript-language-server.exe'),
    path.win32.relative('C:\\repo\\src', 'C:\\repo\\test\\a.ts'),
  ], [true, 'node_repl', 'typescript-language-server.exe', '..\\test\\a.ts']);
  await check('node:path#*', () => [
    path.resolve('/workspace/project', '..', '猫.md'),
    path.normalize('/workspace//tmp/../cache/'),
    path.relative('/workspace/src', '/workspace/test'),
  ], ['/workspace/猫.md', '/workspace/cache/', '../test']);
  await check('node:path#default', async () => {
    const { default: defaultPath } = await import('node:path');
    return defaultPath.join('/workspace', 'src', '../diagnostics/猫.ts');
  }, '/workspace/diagnostics/猫.ts');
  await check('node:path#delimiter', () => ['/bin', '/opt/tools'].join(path.delimiter), '/bin:/opt/tools');
  await check('node:path#sep', () => path.join('/workspace', '猫.md').split(path.sep), ['', 'workspace', '猫.md']);
  await check('node:url#pathToFileURL', () => url.pathToFileURL('/workspace/#猫').href,
    'file:///workspace/%23%E7%8C%AB');
  await check('node:url#fileURLToPath', () => url.fileURLToPath('file:///workspace/%23%E7%8C%AB'), '/workspace/#猫');
  await check('node:url#*', () => {
    const workspace = url.pathToFileURL(filePath).href;
    return [workspace, url.fileURLToPath(workspace)];
  }, [encodedPath, filePath]);
  const util = require('node:util');
  await check('node:util#inspect', () => util.inspect({ title: '猫', count: 2 }),
    "{ title: '猫', count: 2 }");
  await check('node:util#*', () => {
    const circular = { root: { title: '猫' } };
    circular.root.parent = circular;
    return util.inspect(circular, { depth: 6, colors: false, breakLength: 120 });
  }, "<ref *1> { root: { title: '猫', parent: [Circular *1] } }");
  await check('node:util#parseArgs', () => {
    const { values, positionals } = util.parseArgs({ args: ['-v', '--name=猫', 'src'],
      options: { verbose: { type: 'boolean', short: 'v' }, name: { type: 'string' } },
      allowPositionals: true });
    return [values.verbose, values.name, positionals];
  }, [true, '猫', ['src']]);
  await check('node:util#promisify', () => util.promisify((base, done) =>
    queueMicrotask(() => done(null, `${base}/猫`)))('src'), 'src/猫');
  await check('node:util#parseEnv', () => [
    util.parseEnv('FOO="猫"\nBAR=two # note'),
    util.parseEnv('FOO="猫"\nexport BAR=two # note'),
  ], [{ FOO: '猫', BAR: 'two' }, { FOO: '猫', BAR: 'two' }]);
  await check('node:util#types', () => [util.types.isUint8Array(Uint8Array.of(1)), util.types.isUint8Array([1])], [true, false]);
  await check('node:util/types#isPromise', () => {
    const { isPromise } = require('node:util/types');
    return [isPromise(Promise.resolve()), isPromise({ then() {} })];
  }, [true, false]);
  const vm = require('node:vm');
  const context = vm.createContext({ seed: 7 });
  await check('node:vm#createContext', () => [
    vm.runInContext('seed *= 3', context),
    vm.runInContext('Object', context) === Object,
  ], [21, true]);
  await check('node:vm#Script', () => new vm.Script('seed * 2').runInContext(context), 42);
  await check('node:vm#*', async () => {
    const { Script, SourceTextModule, SyntheticModule } = vm;
    return [
      (await errorFrom(() => new Script('const = 1;')))[0],
      await errorFrom(() => new SourceTextModule('export const value = 7;')),
      await errorFrom(() => new SyntheticModule(['value'], function () { this.setExport('value', 7); })),
    ];
  }, [
    'SyntaxError',
    ['Error', null, 'node:vm.SourceTextModule is not supported in the playground'],
    ['Error', null, 'node:vm.SyntheticModule is not supported in the playground'],
  ]);
}

async function workerChecks(check) {
  const { Worker, MessageChannel, MessagePort, receiveMessageOnPort } = require('node:worker_threads');
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(`
    const { parentPort, MessagePort } = require('node:worker_threads');
    parentPort.once('message', ({ value, port }) => {
      port.postMessage([port instanceof MessagePort, value]);
      parentPort.postMessage({ doubled: value * 2, bunMain: Bun.isMainThread });
    });
  `, { eval: true });
  try {
    const channelReply = new Promise(resolve => {
      port1.addEventListener('message', event => resolve(event.data), { once: true });
      port1.start();
    });
    const workerReply = new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error(`Worker exited before reply: ${code}`)));
    });
    worker.postMessage({ value: 21, port: port2 }, [port2]);
    const reply = await workerReply;
    await check('node:worker_threads#parentPort', () => reply.doubled, 42);
    await check('node:worker_threads#MessagePort', async () => [
      port1 instanceof MessagePort, await channelReply,
      (await errorFrom(() => port1.on('message', () => {})))[0],
    ], [true, [true, 21], 'TypeError']);
    await check('global:Bun#isMainThread', () => [Bun.isMainThread, reply.bunMain], [true, false]);
    await check('node:worker_threads#*', async () => {
      const { port1: receiver, port2: sender } = new MessageChannel();
      try {
        const received = new Promise(resolve => {
          receiver.addEventListener('message', event => resolve(event.data), { once: true });
          receiver.start();
        });
        sender.postMessage({ reply: 'thread RPC' });
        return [receiveMessageOnPort(receiver) ?? null, await received];
      } finally {
        receiver.close();
        sender.close();
      }
    }, [null, { reply: 'thread RPC' }]);
  } finally {
    port1.close();
    await worker.terminate();
  }
}

async function nodeBaseline(check) {
  await check('node:assert/strict#default', async () => {
    const { default: assert } = await import('node:assert/strict');
    const bad = await errorFrom(() => assert.equal(21, '21', 'strict mismatch'));
    return bad.slice(0, 2);
  }, ['AssertionError', 'ERR_ASSERTION']);

  await check('node:async_hooks#AsyncLocalStorage', async () => {
    const { AsyncLocalStorage } = require('node:async_hooks');
    const storage = new AsyncLocalStorage();
    let release;
    const barrier = new Promise(resolve => { release = resolve; });
    const first = storage.run('first', async () => {
      await barrier;
      return storage.getStore();
    });
    const second = storage.run('second', async () => {
      await new Promise(resolve => queueMicrotask(resolve));
      release();
      return storage.getStore();
    });
    const isolated = await Promise.all([first, second]);
    return [...isolated, storage.getStore() ?? null];
  }, ['first', 'second', null]);

  await check('node:perf_hooks#performance', () => {
    const { performance } = require('node:perf_hooks');
    const label = 'omp-loop-watchdog-probe';
    try {
      const before = performance.now();
      const start = performance.mark(label);
      const measure = performance.measure(label, label);
      return [start.startTime >= before, measure.duration >= 0, performance.now() >= start.startTime];
    } finally {
      performance.clearMarks(label);
      performance.clearMeasures(label);
    }
  }, [true, true, true]);

  await check('node:inspector#*', async () => {
    const inspector = require('node:inspector');
    return [
      await errorFrom(() => inspector.open(undefined, undefined, false)),
      inspector.url() ?? null,
    ];
  }, [
    ['Error', null, 'node:inspector.open is not supported in the playground: there is no debugger to connect to'],
    null,
  ]);

  await check('node:inspector/promises#*', async () => {
    const { Session } = await import('node:inspector/promises');
    const session = new Session();
    session.connect();
    try {
      await session.post('Profiler.enable');
      return [
        await errorFrom(() => session.post('Profiler.setSamplingInterval', { interval: 100 })),
        await errorFrom(() => session.post('Profiler.start')),
      ];
    } finally {
      session.disconnect();
    }
  }, [
    ['Error', 'ERR_INSPECTOR_COMMAND', 'Inspector error -32000: Profiler.setSamplingInterval is not supported in the playground'],
    ['Error', 'ERR_INSPECTOR_COMMAND', 'Inspector error -32000: Profiler.start is not supported in the playground'],
  ]);

  await check('node:v8#*', async () => {
    const v8 = await import('node:v8');
    v8.setFlagsFromString('--allow-natives-syntax');
    return errorFrom(() => new Function('fn', 'return %GetOptimizationStatus(fn);'));
  }, ['SyntaxError', null, "Unexpected token '%'"]);
}

async function unavailable(check) {
  await check('global:Bun#Archive', () => errorFrom(() => new Bun.Archive({ 'x.txt': 'a' })),
    ['TypeError', null, 'Bun.Archive is not a constructor']);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aizkAAAAASUVORK5CYII=', 'base64');
  await check('global:Bun#Image', () => errorFrom(() => new Bun.Image(png)),
    ['TypeError', null, 'Bun.Image is not a constructor']);
  await check('global:Bun#secrets', () => errorFrom(() => Bun.secrets.get({ service: 'omp-parity', name: 'probe' })),
    ['TypeError', null, "Cannot read properties of undefined (reading 'get')"]);
  const vm = require('node:vm');
  await check('node:vm#SourceTextModule', () => errorFrom(() => new vm.SourceTextModule('export const value = 7;')),
    ['Error', null, 'node:vm.SourceTextModule is not supported in the playground']);
  await check('node:vm#SyntheticModule', () => errorFrom(() => new vm.SyntheticModule(['value'], function () {
    this.setExport('value', 7);
  })), ['Error', null, 'node:vm.SyntheticModule is not supported in the playground']);
}

export async function platformGlobals() {
  const observed = {};
  const failed = [];
  async function check(id, run, expected) {
    try {
      const value = await run();
      if (JSON.stringify(value) !== JSON.stringify(expected)) {
        throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(value)}`);
      }
      observed[id] = value;
    } catch (error) {
      failed.push(`${id}: ${error.message}`);
    }
  }
  for (const group of [bunText, bunHash, bunFormats, codecs, nodeCrypto,
    nodeIO, nodeCore, workerChecks, nodeBaseline, unavailable]) {
    try {
      await group(check);
    } catch (error) {
      failed.push(`${group.name}: ${error.message}`);
    }
  }
  if (failed.length) throw new Error(failed.join('\n'));
  return observed;
}
