import assert from 'node:assert/strict';
import test from 'node:test';
import {requireCpuReadEvidence} from './model-smoke.mjs';

const evidence = {
  profile: 'cpu-read', backend: 'cpu', model: 'K2 Horizon 0.9B Q4',
  exactToolResult: 'kiln-panda-416173', read: 'read smoke.txt',
  linuxPackages: 0, linuxAssetRequests: 0, linuxVMWorkers: 0,
  inference: [{toolDelta: true}],
  modelIntegrity: {sha256: '78bff592aeba235c767c93a0bda5870d5a4a8dca21c2a2d502930dd3078c79f2',
    bytes: 666184064, source: 'local'},
  network: {trustedProxy: true, deniedExternal: true, deniedOtherLoopback: true,
    originBefore: 404, originCutoff: 503, originAfter: null},
};

test('release smoke rejects passing-looking inference without the pinned model and network cutoff', () => {
  for (const report of [
    {...evidence, modelIntegrity: {...evidence.modelIntegrity, sha256: '9'.repeat(64)}},
    {...evidence, network: {...evidence.network, originAfter: 200}},
    {...evidence, network: {...evidence.network, deniedOtherLoopback: false}},
    {...evidence, inference: [{toolDelta: false}]},
  ]) assert.throws(() => requireCpuReadEvidence(report), /Real model smoke did not establish/);
  requireCpuReadEvidence(evidence);
});
