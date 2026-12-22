import {
  assetNames, isArray, isAssetName, verifyPackage,
} from './terminal-package-archive.js';
import type {
  PackagePin, TerminalAsset,
} from './terminal-package-archive.js';

import {inStage} from './terminal-install-failure.js';
import {isTerminalImage, prepareTerminalRuntime} from './terminal-runtime.js';
import type {TerminalImage} from './terminal-runtime.js';
export interface InstalledTerminalPackage {
  readonly version: string;
  readonly active: boolean;
}

export interface TerminalPackages {
  install(archive: Blob): Promise<InstalledTerminalPackage>;
  list(): Promise<readonly InstalledTerminalPackage[]>;
  status(): Promise<InstalledTerminalPackage | undefined>;
  remove(version: string): Promise<boolean>;
  read(version: string, name: TerminalAsset): Promise<Blob | undefined>;
  image(version: string): Promise<TerminalImage>;
  close(): void;
}

const storeName = 'packages';
const installedKey = 'installed';
const imageKey = 'split-image-v1';

// IndexedDB's reads are untyped; narrow the result at the storage boundary.
interface PackageData {
  get(key: IDBValidKey): IDBRequest<unknown>;
  put(value: unknown, key: IDBValidKey): void;
  delete(key: IDBValidKey): void;
}

function access<T>(
  db: IDBDatabase, mode: 'readonly' | 'readwrite', key: IDBValidKey,
  run: (store: PackageData, value: unknown) => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = mode === 'readwrite'
      ? db.transaction(storeName, mode, {durability: 'strict'})
      : db.transaction(storeName);
    tx.onabort = () => {
      reject(tx.error ?? new Error('Terminal package transaction aborted.'));
    };
    const store: PackageData = tx.objectStore(storeName);
    const request = store.get(key);
    request.onsuccess = () => {
      try {
        const result = run(store, request.result);
        tx.oncomplete = () => {
          resolve(result);
        };
      } catch (error) {
        tx.abort();
        reject(error instanceof Error ? error : new Error(
          typeof error === 'string'
            ? error
            : 'Terminal package operation failed.',
          {cause: error},
        ));
      }
    };
  });
}

function installed(value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (isArray(value) && value.every(v => typeof v === 'string')) return value;
  throw new Error('Invalid Terminal package index.');
}

function connect(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('Cannot open terminal package store.'));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
  });
}

// Internal entry point. Only application-owned pins may reach this function.
export async function openPackageStore(
  name: string, pins: readonly PackagePin[],
  splitVersion?: string,
): Promise<TerminalPackages> {
  const db = await inStage('open', () => connect(name));
  const packages: TerminalPackages = {
    async install(archive) {
      const {pin, files} = await verifyPackage(archive, pins);
      const {version} = pin;
      let image: TerminalImage | undefined;
      if (version === splitVersion) {
        const base = files.get('omp-private.initrd.gz');
        const wasm = files.get('v86.wasm');
        if (!base || !wasm) throw new Error('Missing Terminal runtime.');
        const {baseInitrd, omp} = await prepareTerminalRuntime(base, wasm);
        image = {baseInitrd, omp};
      }
      // One transaction: the marker and every asset commit together or not
      // at all, so a failure at any put leaves the prior state untouched.
      return inStage('commit', () => access(
        db, 'readwrite', installedKey, (store, value) => {
          const prior = installed(value).filter(entry => entry !== version);
          for (const [asset, file] of files) store.put(file, [version, asset]);
          if (image) store.put(image, [version, imageKey]);
          store.put([version, ...prior], installedKey);
          return {version, active: true};
        }));
    },
    list() {
      return access(db, 'readonly', installedKey, (_, value) =>
        installed(value).map((version, index) => ({
          version, active: index === 0,
        })));
    },
    status() {
      return inStage('status', () => access(
        db, 'readonly', installedKey, (_, value) => {
          const version = installed(value)[0];
          return version === undefined ? undefined : {version, active: true};
        }));
    },
    remove(version) {
      return access(db, 'readwrite', installedKey, (store, value) => {
        const versions = installed(value);
        if (!versions.includes(version)) return false;
        for (const asset of assetNames) store.delete([version, asset]);
        store.delete([version, imageKey]);
        store.put(versions.filter(entry => entry !== version), installedKey);
        return true;
      });
    },
    async read(version, name) {
      const pin = pins.find(candidate => candidate.version === version);
      if (!pin || !isAssetName(name)) return undefined;
      return access(db, 'readonly', [version, name], (_, value) => {
        if (value === undefined) return undefined;
        if (value instanceof Blob && value.size === pin.files[name].bytes) {
          return value;
        }
        throw new Error(`Invalid stored Terminal asset: ${name}.`);
      });
    },
    async image(version) {
      if (version !== splitVersion) throw new Error('Unknown Terminal image.');
      const key = [version, imageKey];
      const prior = await access(db, 'readonly', key, (_, value) => value);
      if (isTerminalImage(prior)) return prior;
      // Upgrade existing installations locally without fetching a new ZIP.
      const [base, wasm] = await Promise.all([
        packages.read(version, 'omp-private.initrd.gz'),
        packages.read(version, 'v86.wasm'),
      ]);
      if (!base || !wasm) throw new Error('Missing installed runtime.');
      const {baseInitrd, omp} = await prepareTerminalRuntime(base, wasm);
      return access(db, 'readwrite', installedKey, (store, value) => {
        if (installed(value)[0] !== version) {
          throw new Error('Terminal package changed during preparation.');
        }
        store.put({baseInitrd, omp}, key);
        return {baseInitrd, omp};
      });
    },
    close() {
      db.close();
    },
  };
  return packages;
}
