// A small IndexedDB stand-in with real transaction semantics: writes are
// buffered and become visible only when the transaction completes; an abort
// (or an injected fault) discards every one of them.
//
// faults (mutable, read at call time; each returns what to throw or abort
// with, so a test can use a DOMException with an empty message):
//   openError     indexedDB.open fails
//   getError      the first read dooms its transaction
//   throwAtPut    {n, make}: the nth put in a transaction throws at once
//   doomAtPut     {n, make}: the nth put dooms the transaction, which then
//                 aborts at commit
//   commitError   every transaction aborts at commit, after all its puts
const tick = work => { setTimeout(work, 0); };

export function fakeIndexedDB(faults = {}) {
  const committed = new Map();
  const key = value => JSON.stringify(value);

  function transaction() {
    const pending = new Map();
    let puts = 0;
    let doomed = false;
    let doomError = null;
    let aborted = false;
    const doom = error => { doomed = true; doomError = error; };
    const tx = { error: null, oncomplete: null, onabort: null };
    const read = name => pending.has(name) ? pending.get(name)
      : committed.get(name);
    function finish() {
      tick(() => {
        if (aborted) return;
        aborted = true;
        if (doomed || faults.commitError) {
          tx.error = doomed ? doomError : faults.commitError();
          tx.onabort?.();
          return;
        }
        for (const [name, value] of pending) {
          if (value === undefined) committed.delete(name);
          else committed.set(name, value);
        }
        tx.oncomplete?.();
      });
    }
    const store = {
      get(name) {
        const request = { result: undefined, onsuccess: null };
        tick(() => {
          if (faults.getError) doom(faults.getError());
          request.result = read(key(name));
          request.onsuccess?.();
          finish();
        });
        return request;
      },
      put(value, name) {
        puts += 1;
        if (faults.throwAtPut?.n === puts) throw faults.throwAtPut.make();
        if (faults.doomAtPut?.n === puts) doom(faults.doomAtPut.make());
        pending.set(key(name), value);
      },
      delete(name) { pending.set(key(name), undefined); },
    };
    tx.objectStore = () => store;
    tx.abort = () => {
      aborted = true;
      tick(() => { tx.onabort?.(); });
    };
    return tx;
  }

  const db = {
    onversionchange: null, transaction, close() {}, createObjectStore() {},
  };
  return {
    committed,
    open() {
      const request = { result: db, error: null };
      tick(() => {
        if (faults.openError) {
          request.error = faults.openError();
          request.onerror?.();
          return;
        }
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}
