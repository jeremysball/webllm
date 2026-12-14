import { createMotionTrails } from './vision-motion.js';
import { createEdgeSketch } from './vision-edges.js';
import { createCameraSession } from './vision-camera.js';

const root = document.querySelector('#vision-toys');
const dialog = document.querySelector('#settings-dialog');
const tabs = document.querySelector('#settings-tabs');
const canvas = root.querySelector('canvas');
const context = canvas.getContext('2d');
const source = document.createElement('canvas');
source.width = canvas.width = 320;
source.height = canvas.height = 180;
const ink = source.getContext('2d', { willReadFrequently: true });
const video = document.createElement('video');
video.muted = true;
video.playsInline = true;
const motion = createMotionTrails(320, 180);
const edges = createEdgeSketch(320, 180);
let image;
const effect = root.querySelector('#vision-effect');
const threshold = root.querySelector('#vision-threshold');
const persistence = root.querySelector('#vision-decay');
const cameraButton = root.querySelector('#vision-camera');
const demoButton = root.querySelector('#vision-demo');
const pauseButton = root.querySelector('#vision-pause');
const status = root.querySelector('[role=status]');
const options = { threshold: 24, decay: 0.92 };
let frame = 0;
let paused = false;
let active = false;
let last = 0;
const visible = () => dialog.open && tabs.active === 'toys' && !document.hidden;
const reset = () => { motion.reset(); edges.reset(); };
const camera = createCameraSession(video,
  constraints => navigator.mediaDevices.getUserMedia(constraints), state => {
    cameraButton.disabled = state === 'pending' || state === 'live';
    status.textContent = state === 'pending' ? 'Waiting for camera permission… Demo is still playing.'
      : state === 'live' ? 'Camera on · local pixels only. Move to leave a trace.'
        : 'Camera unavailable or permission denied. Synthetic demo is playing; you can try again.';
    reset();
    if (state === 'error') { cancelAnimationFrame(frame); frame = 0; schedule(); }
  });
function synthetic(time) {
  const t = time / 1000;
  ink.fillStyle = '#000';
  ink.fillRect(0, 0, 320, 180);
  ink.strokeStyle = '#cceef1';
  ink.lineWidth = 3;
  for (let i = 0; i < 5; i++) {
    const x = 160 + Math.sin(t * 0.8 + i * 0.72) * 94;
    const y = 90 + Math.cos(t * 1.1 + i * 0.8) * 48;
    ink.beginPath();
    ink.ellipse(x, y, 18 + i * 5, 12 + i * 3, t * 0.3 + i, 0, Math.PI * 2);
    ink.stroke();
  }
  ink.fillStyle = '#f2ddff';
  ink.beginPath();
  ink.arc(160 + Math.cos(t * 1.4) * 120, 90 + Math.sin(t) * 65, 9, 0, Math.PI * 2);
  ink.fill();
}
function schedule() {
  if (active && !paused && !frame) frame = requestAnimationFrame(draw);
}
function draw(time) {
  frame = 0;
  if (!visible()) { reconcile(); return; }
  // Preserve fractional refresh intervals so a 16.6 ms frame isn't dropped.
  const interval = 1000 / 60;
  if (time + 1 < last + interval) { schedule(); return; }
  last = time - last > interval * 2 ? time : last + interval;
  try {
    if (camera.live && video.readyState >= 2) ink.drawImage(video, 0, 0, 320, 180);
    else synthetic(time);
    options.threshold = Number(threshold.value);
    options.decay = Number(persistence.value);
    const pixels = (effect.value === 'motion' ? motion : edges)
      .process(ink.getImageData(0, 0, 320, 180).data, options);
    if (image?.data !== pixels) image = new ImageData(pixels, 320, 180);
    context.putImageData(image, 0, 0);
  } catch {
    camera.stop();
    cameraButton.disabled = false;
    status.textContent = 'Camera processing stopped. Select Play to restart the local demo.';
    paused = true;
    pauseButton.textContent = 'Play';
    return;
  }
  schedule();
}
function useDemo() {
  camera.stop();
  cameraButton.disabled = false;
  reset();
  status.textContent = 'Synthetic demo · no camera needed. Try both effects.';
}
function reconcile() {
  const next = visible();
  if (next === active) return;
  active = next;
  if (!active) {
    cancelAnimationFrame(frame);
    frame = 0;
    useDemo();
    context.clearRect(0, 0, 320, 180);
  } else {
    paused = matchMedia('(prefers-reduced-motion: reduce)').matches;
    pauseButton.textContent = paused ? 'Play' : 'Pause';
    schedule();
  }
}
effect.addEventListener('change', () => {
  useDemo();
  threshold.max = effect.value === 'motion' ? '255' : '1020';
  threshold.value = effect.value === 'motion' ? '24' : '80';
  root.querySelector('#vision-decay-control').hidden = effect.value !== 'motion';
  updateControls();
});
function updateControls() {
  root.querySelector('#vision-threshold-value').value = threshold.value;
  root.querySelector('#vision-decay-value').value = Number(persistence.value).toFixed(2);
}
threshold.addEventListener('input', updateControls);
persistence.addEventListener('input', updateControls);
cameraButton.addEventListener('click', () => {
  if (!visible()) return;
  paused = false;
  pauseButton.textContent = 'Pause';
  schedule();
  if (!navigator.mediaDevices?.getUserMedia) {
    status.textContent = 'Camera unavailable here. Use a secure connection or enjoy the synthetic demo.';
    return;
  }
  void camera.start();
});
demoButton.addEventListener('click', () => { useDemo(); paused = false; pauseButton.textContent = 'Pause'; schedule(); });
pauseButton.addEventListener('click', () => {
  paused = !paused;
  pauseButton.textContent = paused ? 'Play' : 'Pause';
  if (paused) { camera.stop(); cameraButton.disabled = false; cancelAnimationFrame(frame); frame = 0; status.textContent = 'Paused · camera off. Play resumes the synthetic demo.'; }
  else { reset(); schedule(); }
});
document.addEventListener('visibilitychange', reconcile);
window.addEventListener('pagehide', () => {
  active = false;
  useDemo();
  cancelAnimationFrame(frame);
  frame = 0;
  context.clearRect(0, 0, 320, 180);
});
window.addEventListener('pageshow', reconcile);
dialog.addEventListener('close', reconcile);
tabs.addEventListener('wa-tab-show', reconcile);
new MutationObserver(reconcile).observe(dialog, { attributes: true, subtree: true, attributeFilter: ['open', 'active'] });
updateControls();
reconcile();
