type HashData = string | ArrayBuffer | ArrayBufferView;
type HashAlgorithm = 'sha1' | 'sha256' | 'sha512-256';
type HashEncoding = 'hex' | 'base64' | 'base64url' | 'latin1' | 'binary'
  | 'buffer';
type HashTarget = HashEncoding | ArrayBufferView;
type Digest = string | ArrayBufferView;

type FixedHash = {
  readonly byteLength: number;
  update(data: HashData): FixedHash;
  digest(target?: HashTarget): Digest;
};

type FixedHasher = {
  new (): FixedHash;
  readonly byteLength: number;
  hash(data: HashData, target?: HashTarget): Digest;
};

type HashGlobals = {
  SHA256: FixedHasher;
  SHA1: FixedHasher;
  sha(data: HashData, target?: HashTarget): Digest;
  randomUUIDv5(name: HashData, namespace: HashData): string;
};

export type CryptoHasher = new (algorithm: HashAlgorithm) => {
  update(data: HashData): unknown;
  digest(encoding?: HashEncoding): string | Uint8Array;
};

function view(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  return ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input);
}

function asBytes(digest: string | Uint8Array): Uint8Array {
  if (!(digest instanceof Uint8Array)) {
    throw new TypeError('CryptoHasher did not return digest bytes');
  }
  return view(digest);
}

function fixedHasher(
  CryptoHasher: CryptoHasher,
  algorithm: HashAlgorithm,
  byteLength: number,
): FixedHasher {
  return class {
    static readonly byteLength = byteLength;
    readonly byteLength = byteLength;
    #hash = new CryptoHasher(algorithm);

    static hash(data: HashData, target?: HashTarget): Digest {
      return new this().update(data).digest(target);
    }

    update(data: HashData): this {
      this.#hash.update(data);
      return this;
    }

    digest(target?: HashTarget): Digest {
      if (typeof target === 'string') return this.#hash.digest(target);
      if (target === undefined) return asBytes(this.#hash.digest());
      if (target.byteLength < byteLength) {
        throw new TypeError(
          `Hash output requires at least ${String(byteLength)} bytes`,
        );
      }
      view(target).set(asBytes(this.#hash.digest()));
      return target;
    }
  };
}

const NAMESPACES: Readonly<Record<string, string>> = {
  dns: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
  url: '6ba7b811-9dad-11d1-80b4-00c04fd430c8',
  oid: '6ba7b812-9dad-11d1-80b4-00c04fd430c8',
  x500: '6ba7b814-9dad-11d1-80b4-00c04fd430c8',
};

function uuidBytes(namespace: HashData): Uint8Array {
  if (typeof namespace !== 'string') {
    const raw = view(namespace);
    if (raw.length !== 16) throw new TypeError('Expected a 16-byte namespace');
    return raw;
  }
  const key = namespace.toLowerCase();
  const uuid = (Object.hasOwn(NAMESPACES, key) && NAMESPACES[key]) || namespace;
  const format = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  if (!format.test(uuid)) throw new TypeError('Invalid UUID namespace');
  const hex = uuid.replaceAll('-', '');
  return Uint8Array.from({ length: 16 }, (_, i) => (
    Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  ));
}

function uuidV5(
  CryptoHasher: CryptoHasher,
  name: HashData,
  namespace: HashData,
): string {
  const hash = new CryptoHasher('sha1');
  hash.update(uuidBytes(namespace));
  hash.update(name);
  const digest = asBytes(hash.digest());
  const bytes = new DataView(digest.buffer, digest.byteOffset, 16);
  bytes.setUint8(6, (bytes.getUint8(6) & 0x0f) | 0x50);
  bytes.setUint8(8, (bytes.getUint8(8) & 0x3f) | 0x80);
  const hex = (value: number, digits: number): string => (
    value.toString(16).padStart(digits, '0')
  );
  return [
    hex(bytes.getUint32(0), 8),
    hex(bytes.getUint16(4), 4),
    hex(bytes.getUint16(6), 4),
    hex(bytes.getUint16(8), 4),
    hex(bytes.getUint16(10), 4) + hex(bytes.getUint32(12), 8),
  ].join('-');
}

export function hashGlobals(CryptoHasher: CryptoHasher): HashGlobals {
  const SHA256 = fixedHasher(CryptoHasher, 'sha256', 32);
  const SHA1 = fixedHasher(CryptoHasher, 'sha1', 20);
  const SHA512_256 = fixedHasher(CryptoHasher, 'sha512-256', 32);
  return {
    SHA256,
    SHA1,
    sha: (data: HashData, target?: HashTarget): Digest => (
      SHA512_256.hash(data, target)
    ),
    randomUUIDv5: (name: HashData, namespace: HashData): string => (
      uuidV5(CryptoHasher, name, namespace)
    ),
  };
}

export function concatArrayBuffers(
  parts: readonly (ArrayBuffer | ArrayBufferView)[],
  maxLength = Infinity,
  asUint8Array = false,
): ArrayBuffer | Uint8Array {
  if (!(maxLength >= 0)) throw new RangeError('Maximum length must be >= 0');
  const limit = Math.trunc(maxLength);
  let length = 0;
  for (const part of parts) {
    length = Math.min(limit, length + part.byteLength);
    if (length === limit) break;
  }
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    if (offset === length) break;
    const bytes = view(part);
    const count = Math.min(bytes.byteLength, length - offset);
    output.set(count === bytes.byteLength ? bytes : bytes.subarray(0, count),
      offset);
    offset += count;
  }
  return asUint8Array ? output : output.buffer;
}
