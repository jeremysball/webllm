import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  effectivePlacementIdentity, halfGpuLayerCount, localModelDecision,
  localModelLoadOptions, probeGpuPlacement, rememberHalfGpuLayers,
  rememberedHalfGpuLayers, runLocalModelLoad,
} from '../public/components/local-model-load.ts';

// Integration harness for the caller contract in app.js loadLocalModel:
// the app builds the decision, then runLocalModelLoad performs at most
// one eviction and one load. The fake below counts real loadModel/exit
// calls the way the app wiring would issue them, in one page lifetime.
// A fresh fake is a fresh page: it always loads once, because JS state
// does not cross pages. Cache weight reuse across pages is cacheGGUF's
// cache-hit path, covered by the cache suites, not instance reuse.
function fakeCaller() {
  const state = {
    loadedModel: undefined, loads: 0, exits: 0, evictions: 0,
    loadOptions: [], failNextLoad: false, engineLoaded: false,
    cacheResolutions: 0, resolver: async () => 28,
  };
  async function sendWithLayers(entry, device, gpuLayers) {
    const identity = effectivePlacementIdentity(entry, device, gpuLayers);
    const decision = localModelDecision(state.loadedModel, device,
      entry.id, identity);
    state.loadedModel = await runLocalModelLoad(state.loadedModel,
      decision, {
        evictLoaded: async () => {
          state.evictions += 1;
          state.exits += 1;
          state.engineLoaded = false;
          state.loadedModel = undefined;
        },
        loadModel: async () => {
          state.loads += 1;
          state.loadOptions.push(
            localModelLoadOptions(entry, device, gpuLayers));
          if (state.failNextLoad) {
            state.failNextLoad = false;
            throw new Error('load failed');
          }
          state.engineLoaded = true;
        },
      });
    return state.loadedModel;
  }
  return {
    state,
    send: sendWithLayers,
    // Mirrors app.js half ordering: a remembered derived count
    // skips cache resolution entirely. Only a miss resolves through
    // the cache/open/scan stand-in (state.resolver, returns total
    // layers), validates, then remembers the scalar per entry id.
    async sendHalf(entry, device) {
      let gpuLayers = rememberedHalfGpuLayers(entry.id);
      if (gpuLayers === undefined) {
        state.cacheResolutions += 1;
        gpuLayers = halfGpuLayerCount(await state.resolver(entry));
        rememberHalfGpuLayers(entry.id, gpuLayers);
      }
      return sendWithLayers(entry, device, gpuLayers);
    },
  };
}

const k2 = {
  id: 'k2', name: 'K2 Horizon 0.9B Q4', contextTokens: 4096,
};

test('one page: unchanged reuse, changed count reloads exactly once',
  async () => {
    const { state, send } = fakeCaller();
    const legacyKey = await send(k2, 'gpu', undefined);
    assert.equal(legacyKey,
      'gpu/k2/ctx:4096,jinja:1,kwargs:reasoning_effort=low');
    assert.equal(state.loads, 1);
    assert.equal(state.exits, 0);

    // Second prompt in the same page, unchanged settings: reuse.
    assert.equal(await send(k2, 'gpu', undefined), legacyKey);
    assert.equal(state.loads, 1);
    assert.equal(state.exits, 0);

    // Same-page probe switch to an explicit half-derived count.
    const probe = probeGpuPlacement('?gpu_layers=half');
    assert.deepEqual(probe, { kind: 'half' });
    const half = halfGpuLayerCount(28);
    const halfKey = await send(k2, 'gpu', half);
    assert.equal(halfKey,
      'gpu/k2/ctx:4096,layers:14,jinja:1,kwargs:reasoning_effort=low');
    assert.equal(state.loadOptions[1].n_gpu_layers, 14);
    assert.equal(state.loads, 2);
    assert.equal(state.exits, 1);
    assert.equal(state.evictions, 1);

    // The derived half and the explicit 14 are the same identity.
    assert.equal(await send(k2, 'gpu', 14), halfKey);
    assert.equal(state.loads, 2);
    assert.equal(state.exits, 1);

    // Same-page switch back to maximal: exactly one more reload.
    assert.equal(await send(k2, 'gpu', undefined), legacyKey);
    assert.equal(state.loads, 3);
    assert.equal(state.exits, 2);
    assert.equal('n_gpu_layers' in state.loadOptions[2], false);

    // Backend switch to CPU pins n_gpu_layers 0 in the effective load.
    const cpuKey = await send(k2, 'cpu', undefined);
    assert.equal(cpuKey,
      'cpu/k2/ctx:4096,layers:0,jinja:1,kwargs:reasoning_effort=low');
    assert.equal(state.loadOptions[3].n_gpu_layers, 0);
    assert.equal(state.loads, 4);
    assert.equal(state.exits, 3);
  });

test('failed load clears state and the next send loads fresh', async () => {
  const { state, send } = fakeCaller();
  await send(k2, 'gpu', undefined);
  assert.equal(state.loads, 1);

  state.failNextLoad = true;
  await assert.rejects(send(k2, 'gpu', 7), /load failed/);
  assert.equal(state.loads, 2);
  assert.equal(state.exits, 1);
  assert.equal(state.loadedModel, undefined);
  assert.equal(state.engineLoaded, false);

  const key = await send(k2, 'gpu', 7);
  assert.equal(key,
    'gpu/k2/ctx:4096,layers:7,jinja:1,kwargs:reasoning_effort=low');
  assert.equal(state.loads, 3);
  assert.equal(state.exits, 1);
  assert.equal(state.engineLoaded, true);

  // Unchanged after recovery: reuse, no further load.
  assert.equal(await send(k2, 'gpu', 7), key);
  assert.equal(state.loads, 3);
});

test('half second send reuses loaded instance with zero cache resolution',
  async () => {
    const { state, send, sendHalf } = fakeCaller();
    const halfKey =
      'gpu/k2/ctx:4096,layers:14,jinja:1,kwargs:reasoning_effort=low';
    assert.equal(await sendHalf(k2, 'gpu'), halfKey);
    assert.equal(state.loads, 1);
    assert.equal(state.cacheResolutions, 1);

    // Cache evicted after load: resolver now throws. The unchanged
    // loaded instance must still serve with zero second resolution.
    state.resolver = async () => { throw new Error('evicted'); };
    assert.equal(await sendHalf(k2, 'gpu'), halfKey);
    assert.equal(state.cacheResolutions, 1);
    assert.equal(state.loads, 1);
    assert.equal(state.exits, 0);

    // Changed options reload exactly once, still no resolution.
    const legacyKey = await send(k2, 'gpu', undefined);
    assert.notEqual(legacyKey, halfKey);
    assert.equal(state.loads, 2);
    assert.equal(state.exits, 1);
    assert.equal(state.cacheResolutions, 1);
  });
