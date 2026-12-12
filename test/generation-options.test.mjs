import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  readGenerationOptions, savedGenerationOptions,
} from '../public/components/generation-options.ts';

test('generation options clamp to ranges and fall back to defaults', () => {
  assert.deepEqual(
    readGenerationOptions({ temp: '0.5', topP: '0.7', maxTokens: '256' }),
    { temp: 0.5, top_p: 0.7, max_tokens: 256 });
  assert.deepEqual(
    readGenerationOptions({ temp: '9', topP: '0', maxTokens: '99999' }),
    { temp: 2, top_p: 0.05, max_tokens: 4096 });
  assert.deepEqual(
    readGenerationOptions({ temp: '-1', topP: '2', maxTokens: '1' }),
    { temp: 0, top_p: 1, max_tokens: 16 });
  assert.deepEqual(
    readGenerationOptions({ temp: 'x', topP: 'x', maxTokens: 'nope' }),
    { temp: 0.8, top_p: 0.9, max_tokens: 512 });
  assert.equal(readGenerationOptions(
    { temp: '0', topP: '1', maxTokens: '512.6' }).max_tokens, 513);
});

test('saved generation options keep only finite numeric fields', () => {
  assert.deepEqual(savedGenerationOptions(null), {});
  assert.deepEqual(savedGenerationOptions('text'), {});
  assert.deepEqual(savedGenerationOptions({ temp: 0.3 }), { temp: 0.3 });
  assert.deepEqual(
    savedGenerationOptions({ temp: '0.3', top_p: 0.4, max_tokens: NaN }),
    { top_p: 0.4 });
  assert.deepEqual(
    savedGenerationOptions({ temp: 1, top_p: 0.2, max_tokens: 128 }),
    { temp: 1, top_p: 0.2, max_tokens: 128 });
});
