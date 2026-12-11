import { matchesInt4Hash, ownsInt4Buffer } from './int4-verification.js';

addEventListener('message', ({data}: MessageEvent<unknown>) => {
  if (!data || typeof data !== 'object' || !('id' in data) ||
      typeof data.id !== 'number' || !('pin' in data) ||
      typeof data.pin !== 'string' || !('bytes' in data) ||
      !ownsInt4Buffer(data.bytes)) {
    throw new Error('Invalid INT4 verification request.');
  }
  const {id, pin, bytes} = data;
  void matchesInt4Hash(bytes, pin).then(valid => {
    if (valid) {
      postMessage({id, kind: 'verified', bytes}, {transfer: [bytes.buffer]});
    } else {
      postMessage({id, kind: 'mismatch'});
    }
  }).catch(() => { postMessage({id, kind: 'failed'}); });
});
