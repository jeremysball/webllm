import {spawn} from 'node:child_process';

export async function startBrowserServer({root, env = process.env, diagnostics = () => {}}) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: root, env: {...env, PORT: '0'}, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  };
  child.stderr.setEncoding('utf8').on('data', diagnostics);
  let tail = '';
  let timer;
  let readPort;
  try {
    const port = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Staged server did not announce a listening port')), 8000);
      child.on('error', reject);
      child.once('exit', (code, signal) => reject(new Error(`Staged app server stopped (${code ?? signal})`)));
      readPort = chunk => {
        diagnostics(chunk);
        tail = (tail + chunk).slice(-4096);
        const match = tail.match(/wllama listening on 127\.0\.0\.1:(\d+)/);
        if (match) resolve(match[1]);
      };
      child.stdout.setEncoding('utf8').on('data', readPort);
    });
    return {url: new URL(`http://127.0.0.1:${port}/wllama/`), stop};
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
    child.stdout.off('data', readPort);
    child.stdout.on('data', diagnostics);
  }
}
