// Owns camera permission races; no frame ever leaves the canvas pipeline.
export function createCameraSession(video, getUserMedia, onState) {
  let generation = 0;
  let stream = null;
  let pending = false;
  const stopTracks = source => source?.getTracks().forEach(track => track.stop());
  function stop() {
    generation++;
    pending = false;
    stopTracks(stream);
    stream = null;
    video.pause();
    video.srcObject = null;
  }
  async function start() {
    stop();
    const token = generation;
    pending = true;
    onState('pending');
    let acquired;
    try {
      acquired = await getUserMedia({ audio: false, video: {
        facingMode: 'user', width: { ideal: 640 }, height: { ideal: 360 },
      } });
      if (token !== generation) { stopTracks(acquired); return; }
      stream = acquired;
      video.srcObject = stream;
      for (const track of stream.getTracks()) {
        track.addEventListener('ended', () => {
          if (token === generation) { stop(); onState('error'); }
        }, { once: true });
      }
      await video.play();
      if (token !== generation) return;
      pending = false;
      onState('live');
    } catch {
      if (token !== generation) return;
      stop();
      onState('error');
    }
  }
  return { start, stop, get live() { return stream !== null && !pending; } };
}
