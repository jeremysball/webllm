import { finished, type Writable } from 'readable-stream';

export function writableToWeb(writable: Writable): WritableStream {
  let completion: Promise<void>;
  return new WritableStream({
    start(controller) {
      completion = new Promise((resolve, reject) => {
        const cleanup = finished(writable, { readable: false }, (error) => {
          cleanup();
          if (error) reject(error);
          else resolve();
        });
      });
      void completion.catch((error) => controller.error(error));
    },
    write(chunk) {
      // Wait for the actual write, including Node's backpressure and errors.
      return new Promise<void>((resolve, reject) => {
        writable.write(chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : chunk,
          (error) => error ? reject(error) : resolve());
      });
    },
    close() {
      writable.end();
      return completion;
    },
    abort(reason) {
      writable.destroy(reason instanceof Error ? reason : new Error('The operation was aborted', { cause: reason }));
    },
  }, {
    highWaterMark: writable.writableHighWaterMark,
    size: writable.writableObjectMode ? () => 1 : (chunk) => chunk?.byteLength ?? chunk?.length ?? 1,
  });
}
