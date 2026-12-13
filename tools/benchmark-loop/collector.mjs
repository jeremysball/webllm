// Loopback collector CLI. Disabled by default: it refuses to start without
// WEBLLM_BENCH_TOKEN in the environment and always binds loopback.
// Usage: WEBLLM_BENCH_TOKEN=... node tools/benchmark-loop/collector.mjs [--port 8797] [--origin http://127.0.0.1:18774]
import {startCollector} from './server.mjs';

const args = process.argv.slice(2);
let port = 8797;
const origins = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port') port = Number(args[++i]);
  else if (args[i] === '--origin') origins.push(args[++i]);
  else { console.error(`Unknown argument: ${args[i]}`); process.exit(2); }
}
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error('--port must be an integer in [0, 65535].');
  process.exit(2);
}
if (!process.env.WEBLLM_BENCH_TOKEN) {
  console.error('Refusing to start: set WEBLLM_BENCH_TOKEN to a pairing token ' +
    'generated out of band (see docs/webnn-benchmark-runbook.md).');
  process.exit(2);
}
const {baseUrl} = await startCollector({
  enabled: true, port, token: process.env.WEBLLM_BENCH_TOKEN,
  allowedOrigins: origins,
});
console.log(`Benchmark collector listening on ${baseUrl} (loopback only).`);
console.log('Enqueue a preset with an Authorization: Bearer <token> request; ' +
  'see docs/webnn-benchmark-runbook.md.');
