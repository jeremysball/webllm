import assert from 'node:assert/strict';
import { test } from 'node:test';
import { models } from '../public/model-catalog.js';
import {
  savedThinkingOptions, thinkingChatTemplateKwargs, thinkingConfigKey,
  thinkingModeFor, thinkingModesFor, thinkingSupported, withThinkingMode,
} from '../public/components/thinking-options.ts';

// The K2 0.9B GGUF descriptors below are the production catalog entries.
// Their kwargs come from the embedded chat template at the catalog
// revision (8055ef2...): the generation-prompt branch sends an empty
// closed think block when enable_thinking is false, an open think block
// at reasoning_effort high, and raises on any other effort value. The
// publisher card at the same revision instructs passing
// reasoning_effort high via chat_template_kwargs on every request.

test('supported K2 GGUF entry serializes on and off to template kwargs', () => {
  const k2q4 = models.find(entry => entry.id === '0.9B/1B-Q4_K_M');
  assert.equal(thinkingSupported(k2q4), true);
  assert.deepEqual(thinkingModesFor(k2q4), ['default', 'on', 'off']);
  assert.deepEqual(thinkingChatTemplateKwargs(k2q4, 'on'), {
    enable_thinking: true,
    reasoning_effort: 'high',
  });
  assert.deepEqual(thinkingChatTemplateKwargs(k2q4, 'off'), {
    enable_thinking: false,
  });
  // Model default sends no override: the template default applies.
  assert.equal(thinkingChatTemplateKwargs(k2q4, 'default'), undefined);
});

test('unsupported entries never serialize thinking kwargs', () => {
  // Positive control first: a supported entry does produce kwargs, so
  // the absences below cannot pass against a do-nothing implementation.
  const k2q8 = models.find(entry => entry.id === '0.9B/1B-Q8_0');
  assert.deepEqual(thinkingChatTemplateKwargs(k2q8, 'off'), {
    enable_thinking: false,
  });
  for (const entry of models) {
    if (entry.id === '0.9B/1B-Q4_K_M' || entry.id === '0.9B/1B-Q8_0') continue;
    assert.equal(thinkingSupported(entry), false, entry.id);
    assert.deepEqual(thinkingModesFor(entry), ['default'], entry.id);
    assert.equal(thinkingChatTemplateKwargs(entry, 'on'), undefined, entry.id);
    assert.equal(thinkingChatTemplateKwargs(entry, 'off'), undefined, entry.id);
    assert.equal(thinkingChatTemplateKwargs(entry, 'default'), undefined,
      entry.id);
  }
  // ONNX K2 entries share the K2 name but have no thinking-off path.
  for (const id of ['k2-onnx', 'k2-onnx-int4']) {
    const entry = models.find(candidate => candidate.id === id);
    assert.equal(entry.name.startsWith('K2 Horizon'), true, id);
    assert.equal(thinkingSupported(entry), false, id);
  }
});

test('serialized kwargs are copies, not catalog references', () => {
  const k2q4 = models.find(entry => entry.id === '0.9B/1B-Q4_K_M');
  const kwargs = thinkingChatTemplateKwargs(k2q4, 'on');
  kwargs.reasoning_effort = 'low';
  assert.equal(thinkingChatTemplateKwargs(k2q4, 'on').reasoning_effort,
    'high');
});

test('thinking mode persists per model and backend config', () => {
  const key = thinkingConfigKey('0.9B/1B-Q4_K_M', 'cpu');
  assert.equal(key, '0.9B/1B-Q4_K_M|cpu');
  let saved = {};
  saved = withThinkingMode(saved, '0.9B/1B-Q4_K_M', 'cpu', 'off');
  assert.equal(thinkingModeFor(saved, '0.9B/1B-Q4_K_M', 'cpu'), 'off');
  // Same model on another backend and another model stay at default.
  assert.equal(thinkingModeFor(saved, '0.9B/1B-Q4_K_M', 'gpu'), 'default');
  assert.equal(thinkingModeFor(saved, '0.9B/1B-Q8_0', 'cpu'), 'default');
  saved = withThinkingMode(saved, '0.9B/1B-Q4_K_M', 'gpu', 'on');
  assert.equal(thinkingModeFor(saved, '0.9B/1B-Q4_K_M', 'gpu'), 'on');
  assert.equal(thinkingModeFor(saved, '0.9B/1B-Q4_K_M', 'cpu'), 'off');
  // Returning to model default clears only that config's entry.
  saved = withThinkingMode(saved, '0.9B/1B-Q4_K_M', 'cpu', 'default');
  assert.equal(thinkingModeFor(saved, '0.9B/1B-Q4_K_M', 'cpu'), 'default');
  assert.equal(thinkingModeFor(saved, '0.9B/1B-Q4_K_M', 'gpu'), 'on');
  assert.deepEqual(saved, { '0.9B/1B-Q4_K_M|gpu': 'on' });
});

test('saved thinking options keep only well-formed on and off entries', () => {
  assert.deepEqual(savedThinkingOptions(null), {});
  assert.deepEqual(savedThinkingOptions('text'), {});
  assert.deepEqual(savedThinkingOptions([]), {});
  assert.deepEqual(savedThinkingOptions({
    '0.9B/1B-Q4_K_M|cpu': 'off',
    'qwen3-4b|gpu': 'on',
    'llama-3.2-3b|cpu': 'default',
    'no-separator': 'on',
    '|gpu': 'on',
    'qwen3-4b|': 'on',
    'qwen3-4b|cpu': 'high',
    'qwen3-4b|webnn': 42,
  }), {
    '0.9B/1B-Q4_K_M|cpu': 'off',
    'qwen3-4b|gpu': 'on',
  });
  // A restored map round-trips through the sanitizer unchanged.
  const saved = withThinkingMode({}, '0.9B/1B-Q8_0', 'gpu', 'off');
  assert.deepEqual(savedThinkingOptions(saved), saved);
  assert.equal(thinkingModeFor(savedThinkingOptions(saved),
    '0.9B/1B-Q8_0', 'gpu'), 'off');
});

test('invalid modes and configs fall back to model default', () => {
  assert.equal(thinkingModeFor(null, '0.9B/1B-Q4_K_M', 'cpu'), 'default');
  assert.equal(thinkingModeFor({ 'a|cpu': 'sideways' }, 'a', 'cpu'),
    'default');
  assert.throws(() => withThinkingMode({}, 'a', 'cpu', 'sideways'),
    /thinking mode/);
  assert.throws(() => thinkingConfigKey('', 'cpu'), /config/);
  assert.throws(() => thinkingConfigKey('a', ''), /config/);
  assert.throws(() => thinkingConfigKey('a|b', 'cpu'), /config/);
});
