import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MAX_SILENT_RETRIES, silentRetryDelayMs} from '../public/offline-retry.ts';

// Zero-movement background recovery (brief §7): after the first offline
// setup failure shows one stable notice, automatic retries are silent
// (they must not touch the DOM at all in pwa.ts) and bounded. The old
// behaviour rechecked visibly 20s after every failure, forever, and on
// every focus/online event.
test('silent background retries are bounded with growing delays', () => {
  assert.equal(MAX_SILENT_RETRIES, 3);
  assert.equal(silentRetryDelayMs(0), 60_000);
  assert.equal(silentRetryDelayMs(1), 180_000);
  assert.equal(silentRetryDelayMs(2), 300_000);
  assert.equal(silentRetryDelayMs(3), null, 'no silent retry after the bound');
  assert.equal(silentRetryDelayMs(99), null);
});
