import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  browserAvailabilityText, linuxAvailabilityText,
} from '../public/components/terminal-availability.ts';

test('linux availability prefers unsupported, then unpublished', () => {
  assert.match(
    linuxAvailabilityText({
      supported: false, published: false, packageState: 'ready',
    }),
    /secure desktop browser/);
  assert.match(
    linuxAvailabilityText({
      supported: true, published: false, packageState: 'ready',
    }),
    /does not list Terminal support/);
});

test('linux availability reports each package state', () => {
  const base = { supported: true, published: true };
  assert.equal(linuxAvailabilityText({ ...base, packageState: 'checking' }),
    'Checking the local Linux package…');
  assert.match(linuxAvailabilityText({ ...base, packageState: 'error' }),
    /Could not check local storage/);
  assert.match(linuxAvailabilityText({ ...base, packageState: 'missing' }),
    /Install the Linux package/);
  assert.match(linuxAvailabilityText({ ...base, packageState: 'ready' }),
    /runs without a model/);
});

test('browser availability chooses run, missing-build, or needs text', () => {
  assert.match(
    browserAvailabilityText({ canUse: true, hasWorkerVersion: true }),
    /Run OMP with K2/);
  assert.match(
    browserAvailabilityText({ canUse: false, hasWorkerVersion: false }),
    /not included in this release/);
  assert.match(
    browserAvailabilityText({ canUse: false, hasWorkerVersion: true }),
    /cross-origin isolated browser/);
});
