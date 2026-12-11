import { createPackJob } from './onnx-pack-kernel.js';

self.onmessage = ({ data }) => {
  try {
    const job = createPackJob(data);
    while (job.step()) { /* No UI work on this thread. */ }
    self.postMessage({ packed: job.result }, [job.result.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message || String(error) });
  }
};
