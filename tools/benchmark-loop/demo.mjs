// Local loop demonstration: enqueue -> browser-runner execution -> result ->
// next preset, over real loopback HTTP. The synthetic preset here runs the
// paired experiment against in-memory stand-in paths, so this demo proves
// mechanics only; it makes no device or speed claim. Run: node tools/benchmark-loop/demo.mjs
import {SCHEMA} from './contract.mjs';
import {startCollector} from './server.mjs';
import {createRunner} from '../../public/benchmark-loop-client.js';
import {runPairedExperiment} from '../../public/webnn-roundtrip-experiment.js';
import {createBenchmarkCounters} from '../../public/webnn-instrumentation.js';

const TOKEN = 'demo-pairing-token-not-a-secret';
const {server, queue, baseUrl} = await startCollector({
  enabled: true, port: 0, token: TOKEN,
  allowedOrigins: ['http://127.0.0.1:18774'],
});
try {
  const auth = {token: TOKEN, origin: 'http://127.0.0.1:18774'};
  const first = queue.enqueue(
    {schema: SCHEMA, presetId: 'ping', params: {}}, auth);
  const second = queue.enqueue(
    {schema: SCHEMA, presetId: 'synthetic-roundtrip',
     params: {sizes: [16, 64], repetitions: 5, warmup: 2, iterations: 4}}, auth);
  if (!first.ok || !second.ok) throw new Error('enqueue failed');

  const storage = new Map();
  const runner = createRunner({
    baseUrl, token: TOKEN,
    storage: {get: (k) => storage.get(k), set: (k, v) => storage.set(k, v),
      delete: (k) => storage.delete(k)},
    handlers: {
      ping: async () => ({status: 'complete', metrics: {ok: 1}}),
      'synthetic-roundtrip': async (params) => {
        let tick = 0;
        const result = await runPairedExperiment({
          sizes: params.sizes, repetitions: params.repetitions,
          warmup: params.warmup, clock: () => (tick += 10),
          runHost: async (size) => ({output: [size, 2, 1], logicalBytes: size * size * 8}),
          runResident: async (size) => ({output: [size, 2, 1], logicalBytes: 0}),
        });
        const metrics = {simulated: 1};
        for (const entry of result.sizes) {
          if (entry.stats.medianHostMs !== null) {
            metrics[`s${entry.size}MedianHostMs`] = entry.stats.medianHostMs;
            metrics[`s${entry.size}MedianResidentMs`] = entry.stats.medianResidentMs;
            metrics[`s${entry.size}Pairs`] = entry.stats.count;
          }
        }
        return {status: result.valid ? 'complete' : 'failed',
          errorCode: result.valid ? undefined : 'invalid-output', metrics};
      },
    },
  });
  const one = await runner.pollOnce();
  const two = await runner.pollOnce();
  const counters = createBenchmarkCounters({enabled: true, now: () => 0});
  counters.setRequestedDevice('npu');
  counters.observeDevices([]);
  const summary = {
    demo: 'enqueue -> execute -> result -> next preset (mechanics only)',
    firstPoll: one.status, secondPoll: two.status,
    results: queue.listResults().map((r) => ({
      presetId: r.presetId, status: r.status, metrics: r.metrics})),
    queueJobs: queue.exportState().jobs.map((j) => ({presetId: j.presetId, status: j.status})),
    deviceEvidenceIsUnknownWithoutObservation: counters.snapshot().observedDevice === 'unknown',
  };
  console.log(JSON.stringify(summary, null, 2));
  if (one.status !== 'submitted' || two.status !== 'submitted' ||
      queue.listResults().length !== 2) {
    process.exitCode = 1;
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}
