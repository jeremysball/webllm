import assert from 'node:assert/strict';
import test from 'node:test';
import { createCameraSession } from '../public/vision-camera.js';

const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; };
function fixture(play = () => Promise.resolve()) {
  const permissions = [];
  const states = [];
  const video = { srcObject: null, pause() {}, play };
  const camera = createCameraSession(video, constraints => {
    assert.equal(constraints.audio, false);
    const permission = deferred(); permissions.push(permission); return permission.promise;
  }, state => states.push(state));
  const track = new EventTarget();
  track.stops = 0;
  track.stop = () => track.stops++;
  const stream = { getTracks: () => [track] };
  return { camera, permissions, states, video, track, stream };
}
test('live camera stops and detaches, and late permission cannot resurrect it', async () => {
  const f = fixture();
  const live = f.camera.start(); f.permissions[0].resolve(f.stream); await live;
  assert.equal(f.camera.live, true);
  assert.equal(f.video.srcObject, f.stream);
  f.camera.stop();
  assert.equal(f.track.stops, 1);
  assert.equal(f.video.srcObject, null);
  const pending = f.camera.start(); f.camera.stop(); f.permissions[1].resolve(f.stream); await pending;
  assert.equal(f.track.stops, 2);
  assert.equal(f.camera.live, false);
  assert.deepEqual(f.states, ['pending', 'live', 'pending']);
});
test('playback race, denial, playback error and ended track all clean up', async () => {
  const playback = deferred();
  const f = fixture(() => playback.promise);
  const run = f.camera.start(); f.permissions[0].resolve(f.stream);
  await Promise.resolve();
  assert.equal(f.video.srcObject, f.stream);
  f.camera.stop(); playback.resolve(); await run;
  assert.equal(f.track.stops, 1);
  assert.equal(f.camera.live, false);
  const denied = f.camera.start(); f.permissions[1].reject(new Error('denied')); await denied;
  assert.equal(f.states.at(-1), 'error');
  f.video.play = () => Promise.reject(new Error('playback'));
  const bad = f.camera.start(); f.permissions[2].resolve(f.stream); await bad;
  assert.equal(f.track.stops, 2);
  f.video.play = () => Promise.resolve();
  const good = f.camera.start(); f.permissions[3].resolve(f.stream); await good;
  assert.equal(f.camera.live, true);
  f.track.dispatchEvent(new Event('ended'));
  assert.equal(f.track.stops, 3);
  assert.equal(f.video.srcObject, null);
  assert.equal(f.states.at(-1), 'error');
});
