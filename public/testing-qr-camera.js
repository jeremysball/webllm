import {decodeQR} from 'qr/decode.js';

// Read a bounded local camera frame. No image enters the testing channel.
export async function scanPairingQr(video, signal) {
  const stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}, audio:false});
  const close = () => {
    stream.getTracks().forEach(track => track.stop());
    if (video.srcObject === stream) video.srcObject = null;
  };
  signal.addEventListener('abort',close,{once:true});
  try {
    signal.throwIfAborted();
    video.srcObject = stream;
    await video.play();
    signal.throwIfAborted();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d',{willReadFrequently:true});
    return await new Promise((resolve,reject) => {
      const finish = value => {
        clearInterval(timer);
        signal.removeEventListener('abort',abort);
        resolve(value);
      };
      const abort = () => {
        clearInterval(timer);
        reject(signal.reason);
      };
      const timer = setInterval(() => {
        if (!stream.active) { finish(null); return; }
        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
        const scale = Math.min(1,800 / Math.max(video.videoWidth,video.videoHeight));
        const width = Math.max(1,Math.round(video.videoWidth * scale));
        const height = Math.max(1,Math.round(video.videoHeight * scale));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        context.drawImage(video,0,0,width,height);
        let code;
        try { code = decodeQR(context.getImageData(0,0,width,height)); }
        catch { return; } // No readable QR in this frame.
        if (code.length <= 8192 && /^TABRUN1\.[A-Za-z0-9_-]+$/.test(code)) finish(code);
      },125);
      signal.addEventListener('abort',abort,{once:true});
    });
  } finally {
    signal.removeEventListener('abort',close);
    close();
  }
}
