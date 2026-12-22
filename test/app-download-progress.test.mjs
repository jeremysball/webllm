import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  downloadProgressLabel,
} from '../public/components/app-download-progress.ts';

const MIB = 1024 ** 2;

test('download label without a total shows only the received size', () => {
  assert.deepEqual(downloadProgressLabel('Downloading model', 0, 0), {
    percent: undefined,
    text: 'Downloading model · 0.0 MiB',
  });
  assert.deepEqual(downloadProgressLabel('Downloading model',
    2 * MIB, 0), {
    percent: undefined,
    text: 'Downloading model · 2.0 MiB',
  });
});

test('download label with a total shows floored percent and both sizes', () => {
  assert.deepEqual(downloadProgressLabel('Downloading model',
    5 * MIB, 10 * MIB), {
    percent: 50,
    text: 'Downloading model · 50% · 5.0 MiB / 10.0 MiB',
  });
  // 2/3 floors to 66, not 67.
  assert.deepEqual(downloadProgressLabel('Downloading model',
    2 * MIB, 3 * MIB), {
    percent: 66,
    text: 'Downloading model · 66% · 2.0 MiB / 3.0 MiB',
  });
});

test('download label clamps percent at 100 when loaded passes total', () => {
  assert.deepEqual(downloadProgressLabel('Preparing INT4 model',
    12 * MIB, 10 * MIB), {
    percent: 100,
    text: 'Preparing INT4 model · 100% · 12.0 MiB / 10.0 MiB',
  });
});

test('download label formats fractional MiB to one decimal', () => {
  assert.deepEqual(downloadProgressLabel('Downloading model',
    MIB / 2, MIB), {
    percent: 50,
    text: 'Downloading model · 50% · 0.5 MiB / 1.0 MiB',
  });
});
