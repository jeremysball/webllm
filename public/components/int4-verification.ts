declare const __INT4_VERIFY_WORKER_URL__: string;

export const int4RangeBytes = 4 * 1024 * 1024;
type Bytes = Uint8Array<ArrayBuffer>;
type Result = Bytes | null;
type Failure = {reason: unknown};
type Outcome = Result | Failure | undefined;
type Verify = (bytes: Bytes, pin: string, signal: AbortSignal,
  mismatch: string) => Promise<Bytes>;

type Verifier = {
  verify: Verify;
  close(reason?: unknown): void;
};

type Pending = {
  size: number;
  finish(outcome: Outcome): void;
};

export function ownsInt4Buffer(value: unknown): value is Bytes {
  return value instanceof Uint8Array && value.buffer instanceof ArrayBuffer &&
    value.byteOffset === 0 && value.byteLength === value.buffer.byteLength;
}

export async function matchesInt4Hash(
  bytes: Bytes, pin: string,
): Promise<boolean> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, '0'))
    .join('') === pin;
}

// One lazy verifier per preparation. Common files can be opened in parallel.
export function createInt4Verifier(): Verifier {
  const pending = new Map<number, Pending>();
  let worker: Worker | undefined;
  let unavailable = false;
  let stopped: Failure | undefined;
  let next = 0;

  function close(reason: unknown = new DOMException(
    'INT4 verification stopped.', 'AbortError',
  )): void {
    if (stopped) return;
    stopped = {reason};
    worker?.terminate();
    worker = undefined;
    for (const job of pending.values()) job.finish(stopped);
  }

  function onMessage({data}: MessageEvent<unknown>): void {
    if (stopped) return;
    if (data && typeof data === 'object' && 'id' in data &&
        typeof data.id === 'number' && 'kind' in data) {
      const job = pending.get(data.id);
      if (job) {
        if (data.kind === 'mismatch') {
          job.finish(null);
          return;
        }
        if (data.kind === 'verified' && 'bytes' in data &&
            ownsInt4Buffer(data.bytes) && data.bytes.byteLength === job.size) {
          job.finish(data.bytes);
          return;
        }
        if (data.kind === 'failed') {
          close(new Error('INT4 verification worker failed to hash.'));
          return;
        }
      }
    }
    close(new Error('INT4 verification worker returned an invalid result.'));
  }

  function getWorker(): Worker | undefined {
    if (worker || unavailable || typeof Worker !== 'function' ||
        typeof __INT4_VERIFY_WORKER_URL__ === 'undefined') return worker;
    try {
      const url = new URL(__INT4_VERIFY_WORKER_URL__, document.baseURI);
      worker = new Worker(url, {type: 'module'});
    } catch {
      unavailable = true;
      return;
    }
    worker.onmessage = onMessage;
    worker.onerror = (event: ErrorEvent) => {
      event.preventDefault();
      close(new Error('INT4 verification worker failed to load or run.'));
    };
    worker.onmessageerror = () => {
      close(new Error('INT4 verification worker returned unreadable data.'));
    };
    return worker;
  }

  function transfer(active: Worker, bytes: Bytes, pin: string,
    signal: AbortSignal): Promise<Outcome> {
    const {buffer, byteLength: size} = bytes;
    const id = ++next;
    return new Promise(resolve => {
      const abort = () => {
        try { signal.throwIfAborted(); } catch (reason) { close(reason); }
      };
      const job: Pending = {
        size,
        finish(outcome) {
          signal.removeEventListener('abort', abort);
          pending.delete(id);
          resolve(outcome);
        },
      };
      pending.set(id, job);
      signal.addEventListener('abort', abort, {once: true});
      try {
        active.postMessage({id, bytes, pin}, [buffer]);
      } catch (error) {
        // A synchronous send failure is recoverable only if we still own it.
        if (buffer.byteLength === size) job.finish(undefined);
        else close(error);
        return;
      }
      if (buffer.byteLength !== 0) {
        close(new Error('INT4 verification worker did not take ownership.'));
      }
    });
  }

  return {
    close,
    async verify(bytes, pin, signal, mismatch) {
      signal.throwIfAborted();
      if (stopped) throw stopped.reason;
      let verified: Result | undefined;
      if (bytes.byteLength > int4RangeBytes) {
        if (!ownsInt4Buffer(bytes)) {
          throw new Error('INT4 verification requires a complete buffer.');
        }
        const active = getWorker();
        if (active) {
          const outcome = await transfer(active, bytes, pin, signal);
          if (outcome && 'reason' in outcome) throw outcome.reason;
          verified = outcome;
        }
      }
      if (verified === undefined) {
        signal.throwIfAborted();
        verified = await matchesInt4Hash(bytes, pin) ? bytes : null;
      }
      signal.throwIfAborted();
      if (!verified) throw new Error(mismatch);
      return verified;
    },
  };
}
