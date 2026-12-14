// FP16 source manifests for builds without a baked-in ONNX catalog.
//
// A clean static build ships no model weights (they are gitignored
// and unshipped). Prepare model therefore derives its manifest from
// the explicitly selected source: the user's unpacked FP16 folder,
// or a mirror directory publishing manifest.json. The derived
// {path, bytes} list is exactly what staging verifies against and
// what generation later reads from the cache, so Prepare and
// generate always consume the same prepared source.

export const CORE_FILES = [
  'model.onnx',
  'tokenizer.json',
  'tokenizer_config.json',
];

const SHARD_PATTERN = /^model\.[a-z0-9_.]+\.weight$/;

export function isModelFile(path) {
  return CORE_FILES.includes(path) || SHARD_PATTERN.test(path);
}

function ordered(entries) {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const core = CORE_FILES.filter((path) => byPath.has(path))
    .map((path) => byPath.get(path));
  const shards = [...byPath.keys()]
    .filter((path) => SHARD_PATTERN.test(path)).sort()
    .map((path) => byPath.get(path));
  return [...core, ...shards];
}

function requireCore(entries, where) {
  const present = new Set(entries.map((entry) => entry.path));
  const missing = CORE_FILES.filter((path) => !present.has(path));
  if (missing.length) {
    throw new Error(
      `${where} is missing ${missing.join(', ')}. Select the unpacked ` +
      'K2 FP16 ONNX folder containing model.onnx, tokenizer.json and ' +
      'tokenizer_config.json, then Prepare model again.');
  }
  return ordered(entries);
}

// files: iterable of {name, size} (File objects or test doubles).
export function manifestFromFolder(files) {
  const entries = [];
  for (const file of files) {
    if (!file || typeof file.name !== 'string') continue;
    if (!isModelFile(file.name)) continue;
    if (!Number.isFinite(file.size) || file.size < 0) continue;
    entries.push({ path: file.name, bytes: file.size });
  }
  return requireCore(entries, 'The selected folder');
}

// data: parsed manifest.json — [{path, bytes}] or {files: [...]},
// as published beside the FP16 files in a mirror directory.
export function manifestFromMirror(data) {
  const raw = Array.isArray(data) ? data : data?.files;
  if (!Array.isArray(raw)) {
    throw new Error(
      'manifest.json must be an array of {path, bytes} entries or an ' +
      'object with a files array. Publish it beside the FP16 files in ' +
      'the mirror directory, or select the local folder source.');
  }
  const entries = [];
  for (const entry of raw) {
    if (!entry || typeof entry.path !== 'string') continue;
    if (!isModelFile(entry.path)) continue;
    if (!Number.isFinite(entry.bytes) || entry.bytes <= 0) continue;
    entries.push({ path: entry.path, bytes: entry.bytes });
  }
  return requireCore(entries, 'The mirror manifest');
}
