import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as contract from '../public/inference-contract.js';
import {
  fixtureText, inferenceInventory, parseInferencePlan, summarizeInferenceRuns,
} from '../public/inference-contract.js';

const defaults = {
  threads: 2, context: 4096, batch: 64, temperature: 0, topP: 0.9,
  seed: 42, maxTokens: 96, thinking: 'off',
};

test('exports the versioned contract surface', () => {
  assert.deepEqual(Object.keys(contract).sort(), [
    'fixtureText', 'inferenceInventory', 'isInferenceReceipt', 'parseInferencePlan',
    'summarizeInferenceRuns',
  ]);
});

test('inventory is plain JSON, pinned to CPU Wllama and the official K2 Q4, with no raw URL', () => {
  assert.deepEqual(
    JSON.parse(JSON.stringify(inferenceInventory)), inferenceInventory);
  assert.equal(Object.isFrozen(inferenceInventory), true);
  assert.equal(inferenceInventory.version, 1);
  assert.equal(inferenceInventory.backend.engine, 'wllama-wasm');
  assert.equal(inferenceInventory.backend.device, 'cpu');
  assert.equal(inferenceInventory.model.bytes, 666184064);
  assert.equal(inferenceInventory.model.quantization, 'Q4_K_M');
  assert.equal(inferenceInventory.model.fixed, true);
  assert.equal(inferenceInventory.model.configurable, false);
  assert.match(inferenceInventory.model.artifactSha256, /^[0-9a-f]{64}$/);
  assert.match(inferenceInventory.model.templateSha256, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(inferenceInventory).includes('http'), false);
  assert.deepEqual(inferenceInventory.limits, {
    maxVariants: 2, maxRepetitions: 3, maxRuns: 6, maxTokensPerRun: 96,
    maxContext: 4096, maxThreads: 4, maxBatch: 128,
  });
  assert.deepEqual(inferenceInventory.defaults, {
    ...defaults, repetitions: 1, orderSeed: 0,
  });
});

test('inventory fields carry scopes, native names and bounds; unsupported knobs give reasons', () => {
  const { fields } = inferenceInventory;
  assert.deepEqual(Object.keys(fields).sort(), [
    'batch', 'context', 'maxTokens', 'seed', 'temperature', 'thinking',
    'threads', 'topP',
  ]);
  assert.equal(fields.threads.native, 'n_threads');
  assert.equal(fields.threads.scope, 'load-time');
  assert.equal(fields.threads.restartRequired, true);
  assert.equal(fields.context.native, 'n_ctx');
  assert.equal(fields.batch.native, 'n_batch');
  assert.equal(fields.temperature.native, 'temperature');
  assert.equal(fields.temperature.scope, 'per-request');
  assert.equal(fields.topP.native, 'top_p');
  assert.equal(fields.seed.native, 'seed');
  assert.deepEqual(
    [fields.seed.min, fields.seed.max], [0, 2147483647]);
  assert.equal(fields.maxTokens.native, 'max_tokens');
  assert.equal(fields.maxTokens.max, 96);
  assert.deepEqual(fields.thinking.values, ['off', 'on', 'default']);
  assert.equal(fields.thinking.native, 'chat_template_kwargs');
  assert.match(fields.thinking.modelId, /0\.9B\/1B-Q4_K_M/);

  const unsupported = new Map(
    inferenceInventory.unsupported.map(entry => [entry.key, entry.reason]));
  for (const key of [
    'webnn', 'webgpu', 'kvCachePlacement', 'kvCachePrecision',
    'devicePlacement', 'graphOptions', 'speculativeDecoding',
    'transferSettings',
  ]) {
    assert.equal(typeof unsupported.get(key), 'string', key);
    assert.match(unsupported.get(key), /\S/, key);
  }
  // The contract distinguishes requested values from observed evidence.
  assert.match(inferenceInventory.evidence.threads, /getNumThreads/);
  assert.match(inferenceInventory.evidence.context, /loaded context/i);
});

test('fixtures are a frozen own map: arithmetic targets 4, sequence is a long bounded prompt', () => {
  assert.equal(Object.isFrozen(fixtureText), true);
  assert.deepEqual(Object.keys(fixtureText).sort(), ['arithmetic', 'omp-tool', 'sequence']);
  assert.equal(Object.hasOwn(fixtureText, 'arithmetic'), true);
  assert.equal(Object.hasOwn(fixtureText, 'sequence'), true);
  assert.match(fixtureText.arithmetic, /2\s*\+\s*2/);
  assert.equal(
    inferenceInventory.fixtures.arithmetic.targetNormalizedAnswer, '4');
  const sequence = fixtureText.sequence;
  assert.equal(sequence.length > 100 && sequence.length <= 512, true);
  assert.match(sequence, /1 to 60/);
  assert.equal(sequence.includes('http'), false);
});

test('minimal plan fills every default in config and nothing in requested', () => {
  const plan = parseInferencePlan({
    version: 1, fixture: 'arithmetic', variants: [{}],
  });
  assert.deepEqual(plan, {
    version: 1, fixture: 'arithmetic', repetitions: 1, orderSeed: 0,
    variants: [{}],
    steps: [{variant: 0, requested: {}, config: {...defaults}}],
  });
});

test('explicit values equal to a default stay in requested; omitted keys do not', () => {
  const plan = parseInferencePlan({
    version: 1, fixture: 'sequence',
    variants: [{threads: 2, temperature: 0}, {seed: 7, thinking: 'on'}],
  });
  assert.deepEqual(plan.variants, [
    {threads: 2, temperature: 0}, {seed: 7, thinking: 'on'},
  ]);
  assert.deepEqual(plan.steps[0].requested, {threads: 2, temperature: 0});
  assert.deepEqual(plan.steps[0].config, {...defaults});
  assert.deepEqual(plan.steps[1].config, {
    ...defaults, seed: 7, thinking: 'on',
  });
});

test('two variants run once each per repetition, capped at six replayable steps', () => {
  const wire = {
    version: 1, fixture: 'arithmetic',
    variants: [{seed: 1}, {seed: 2}], repetitions: 3, orderSeed: 42,
  };
  const plan = parseInferencePlan(wire);
  assert.equal(plan.steps.length, 6);
  // mulberry32-v1 with orderSeed 42 draws BA, AB, BA.
  assert.deepEqual(
    plan.steps.map(step => step.variant), [1, 0, 0, 1, 1, 0]);
  for (let rep = 0; rep < 3; rep += 1) {
    assert.deepEqual(
      plan.steps.slice(rep * 2, rep * 2 + 2).map(s => s.variant)
        .sort((a, b) => a - b), [0, 1]);
  }
  assert.deepEqual(parseInferencePlan(wire), plan);
});

test('plan copies are separate plain objects, isolated from the caller input', () => {
  const wireVariant = {seed: 7};
  const plan = parseInferencePlan({
    version: 1, fixture: 'arithmetic',
    variants: [wireVariant, wireVariant], repetitions: 2,
  });
  wireVariant.seed = 99;
  assert.deepEqual(plan.variants, [{seed: 7}, {seed: 7}]);
  assert.notEqual(plan.variants[0], plan.variants[1]);
  assert.notEqual(plan.steps[0].requested, plan.steps[1].requested);
  assert.notEqual(plan.steps[0].requested, plan.steps[0].config);
  assert.equal(Object.getPrototypeOf(plan.steps[0].config), Object.prototype);
});

test('boundary values are accepted', () => {
  const plan = parseInferencePlan({
    version: 1, fixture: 'sequence', repetitions: 3,
    orderSeed: 4294967295,
    variants: [
      {threads: 1, context: 512, batch: 1, temperature: 2, topP: 1,
        seed: 0, maxTokens: 1, thinking: 'default'},
      {threads: 4, context: 4096, batch: 128, temperature: 0, topP: 0.05,
        seed: 2147483647, maxTokens: 96, thinking: 'off'},
    ],
  });
  assert.equal(plan.steps.length, 6);
  assert.equal(
    plan.steps.find(step => step.variant === 0).config.thinking, 'default');
});

test('strict validation rejects malformed plans, unknown keys and out-of-bounds values', () => {
  const base = {version: 1, fixture: 'arithmetic', variants: [{}]};
  const bad = [
    null, [], 'plan', 42,
    {...base, version: 2}, {...base, version: '1'},
    {fixture: 'arithmetic', variants: [{}]},
    {...base, fixture: 'other'}, {...base, fixture: undefined},
    {...base, prompt: '2+2?'}, {...base, url: 'https://x.invalid/'},
    {...base, variants: undefined}, {...base, variants: []},
    {...base, variants: [{}, {}, {}]}, {...base, variants: 'x'},
    {...base, variants: [null]}, {...base, variants: [[]]},
    {...base, variants: [{prompt: 'hi'}]},
    {...base, variants: [{n_threads: 2}]},
    {...base, variants: [{threads: 0}]}, {...base, variants: [{threads: 5}]},
    {...base, variants: [{threads: 1.5}]},
    {...base, variants: [{threads: '2'}]},
    {...base, variants: [{threads: NaN}]},
    {...base, variants: [{threads: Infinity}]},
    {...base, variants: [{threads: true}]},
    {...base, variants: [{threads: null}]},
    {...base, variants: [{context: 511}]},
    {...base, variants: [{context: 4097}]},
    {...base, variants: [{batch: 0}]}, {...base, variants: [{batch: 129}]},
    {...base, variants: [{temperature: -0.1}]},
    {...base, variants: [{temperature: 2.1}]},
    {...base, variants: [{topP: 0}]}, {...base, variants: [{topP: 1.1}]},
    {...base, variants: [{seed: -1}]},
    {...base, variants: [{seed: 2147483648}]},
    {...base, variants: [{seed: 1.5}]},
    {...base, variants: [{maxTokens: 0}]},
    {...base, variants: [{maxTokens: 97}]},
    {...base, variants: [{thinking: 'low'}]},
    {...base, variants: [{thinking: 'ON'}]},
    {...base, variants: [{thinking: true}]},
    {...base, repetitions: 0}, {...base, repetitions: 4},
    {...base, repetitions: 2.5}, {...base, repetitions: '2'},
    {...base, orderSeed: -1}, {...base, orderSeed: 4294967296},
    {...base, orderSeed: 1.5},
    {...base, variants: [{[Symbol('x')]: 1}]},
  ];
  for (const value of bad) {
    assert.throws(() => parseInferencePlan(value), undefined,
      JSON.stringify(value, (k, v) =>
        typeof v === 'symbol' ? 'symbol' : v));
  }
});

test('summarizeInferenceRuns is descriptive only: counts and metric ranges, no verdict', () => {
  const summary = summarizeInferenceRuns([
    {variant: 0, outputTokens: 10, tokensPerSecond: 10, ttftMs: 100},
    {variant: 0, outputTokens: 20, tokensPerSecond: 20, ttftMs: 300},
    {variant: 1, outputTokens: 8, tokensPerSecond: 8},
    {variant: 1, note: 'ignored unknown field'},
  ]);
  assert.deepEqual(summary, {
    totalRuns: 4,
    byVariant: [
      {variant: 0, runs: 2,
        outputTokens: {count: 2, total: 30, min: 10, max: 20, mean: 15},
        tokensPerSecond: {count: 2, total: 30, min: 10, max: 20, mean: 15},
        ttftMs: {count: 2, total: 400, min: 100, max: 300, mean: 200}},
      {variant: 1, runs: 2,
        outputTokens: {count: 1, total: 8, min: 8, max: 8, mean: 8},
        tokensPerSecond: {count: 1, total: 8, min: 8, max: 8, mean: 8}},
    ],
  });
  assert.equal('passed' in summary, false);
  assert.deepEqual(summarizeInferenceRuns([]),
    {totalRuns: 0, byVariant: []});
  assert.throws(() => summarizeInferenceRuns(null));
  assert.throws(() => summarizeInferenceRuns([null]));
  assert.throws(() => summarizeInferenceRuns([{variant: '0'}]));
  assert.throws(() => summarizeInferenceRuns([{variant: -1}]));
});
