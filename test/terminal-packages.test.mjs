import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';

function devtools(browser) {
  const pending = new Map();
  let text = '';
  let id = 0;
  browser.stdio[4].setEncoding('utf8');
  browser.stdio[4].on('data', chunk => {
    text += chunk;
    let end;
    while ((end = text.indexOf('\0')) !== -1) {
      const message = JSON.parse(text.slice(0, end));
      text = text.slice(end + 1);
      const key = message.id ?? `${message.sessionId}:${message.method}`;
      pending.get(key)?.(message);
      pending.delete(key);
    }
  });
  let disconnected;
  function disconnect(error) {
    disconnected = error.message;
    for (const handle of pending.values()) {
      handle({error: {message: disconnected}});
    }
    pending.clear();
  }
  browser.on('error', disconnect);
  browser.on('exit', (code, signal) => {
    disconnect(new Error(`Chromium exited (${code ?? signal})`));
  });
  browser.stdio[3].on('error', disconnect);
  return {
    send(method, params, sessionId) {
      return new Promise((resolve, reject) => {
        if (disconnected) { reject(new Error(disconnected)); return; }
        const key = ++id;
        pending.set(key, ({error, result}) => {
          if (error) reject(new Error(error.message));
          else resolve(result);
        });
        browser.stdio[3].write(JSON.stringify({id: key, method, params,
          sessionId}) + '\0');
      });
    },
    event(method, sessionId) {
      return new Promise((resolve, reject) => {
        pending.set(`${sessionId}:${method}`, ({error, params}) => {
          if (error) reject(new Error(error.message));
          else resolve(params);
        });
      });
    },
  };
}

test('verified Terminal ZIPs and atomic native IndexedDB storage', {
  timeout: 15_000,
}, async t => {
  const dir = await mkdtemp(resolve('.terminal-package-test-'));
  let browser;
  let closed;
  let stderr = '';
  async function stop() {
    if (browser && browser.exitCode === null && browser.signalCode === null) {
      browser.kill();
    }
    await closed;
  }
  t.signal.addEventListener('abort', () => { browser?.kill(); }, {once: true});
  try {
    execFileSync('bun', ['build', 'test/terminal-packages.browser.mjs',
      '--target=browser', '--outfile', `${dir}/cases.js`]);
    const path = `${dir}/index.html`;
    await writeFile(path, '<!doctype html><script src="cases.js"></script>');
    browser = spawn('chromium', [
      '--headless', '--no-sandbox', '--disable-dev-shm-usage',
      '--disable-background-networking', '--disable-component-update',
      '--disable-sync', '--no-first-run', '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND', `--user-data-dir=${dir}/profile`,
      '--remote-debugging-pipe', 'about:blank',
    ], {
      env: {...process.env, HOME: dir, XDG_CONFIG_HOME: dir,
        XDG_CACHE_HOME: dir},
      stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    });
    closed = once(browser, 'close').catch(() => undefined);
    browser.stderr.on('data', chunk => { stderr += chunk; });
    const {send, event} = devtools(browser);
    const {targetId} = await send('Target.createTarget', {url: 'about:blank'});
    const {sessionId} = await send('Target.attachToTarget', {
      targetId, flatten: true,
    });
    await send('Page.enable', {}, sessionId);
    const loaded = event('Page.loadEventFired', sessionId);
    await Promise.all([loaded, send('Page.navigate', {
      url: pathToFileURL(path).href,
    }, sessionId)]);
    const result = await send('Runtime.evaluate', {
      expression: 'globalThis.terminalPackageTests()',
      awaitPromise: true, returnByValue: true,
    }, sessionId);
    assert.equal(result.exceptionDetails, undefined,
      result.exceptionDetails?.exception?.description);
    assert.equal(result.result.value, 'passed');
  } catch (error) {
    if (stderr) t.diagnostic(stderr);
    throw error;
  } finally {
    await stop();
    await rm(dir, {recursive: true, force: true});
  }
});
