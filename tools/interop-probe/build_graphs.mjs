// Dependency-free builder for the probe's Identity graphs.
//
// The graphs are tiny (one Identity node, float32 input "x" -> output
// "y", static shape). They are encoded with a minimal protobuf writer
// instead of the python `onnx` package so the probe stays runnable
// offline — including on a laptop with no python-onnx venv — and so the
// committed .onnx bytes are reproducible from node alone:
//
//   node tools/interop-probe/build_graphs.mjs
//
// writes graphs/identity_768.onnx (3 KiB payload) and
// graphs/identity_24576.onnx (96 KiB payload) and prints SHA-256s.
// Correctness of the encoding is verified by loading the graphs in ORT
// (test/interop-probe.test.mjs) and by the browser probe itself.
import {writeFile, mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const encoder = new TextEncoder();

function varint(n) {
  const bytes = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    bytes.push(b);
  } while (v);
  return Uint8Array.from(bytes);
}

function concat(parts) {
  const size = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(size);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

// field with wire type 2 (length-delimited): tag, length, payload bytes
function lenField(field, payload) {
  return concat([varint((field << 3) | 2), varint(payload.length), payload]);
}

function varField(field, value) {
  return concat([varint(field << 3), varint(value)]);
}

function strField(field, text) {
  return lenField(field, encoder.encode(text));
}

function valueInfo(name, elements) {
  const dim = varField(1, elements);            // Dimension.dim_value
  const shape = lenField(1, dim);               // TensorShapeProto.dim
  const tensor = concat([
    varField(1, 1),                             // elem_type = FLOAT
    lenField(2, shape),                         // shape
  ]);
  const type = lenField(1, tensor);             // TypeProto.tensor_type
  return concat([strField(1, name), lenField(2, type)]);
}

export function graphFileName(elements) {
  return `identity_${elements}.onnx`;
}

export function buildIdentityGraph(elements) {
  if (!Number.isInteger(elements) || elements <= 0) {
    throw new Error(`elements must be a positive integer, got ${elements}`);
  }
  const node = concat([
    strField(1, 'x'),                           // NodeProto.input
    strField(2, 'y'),                           // NodeProto.output
    strField(4, 'Identity'),                    // NodeProto.op_type
  ]);
  const graph = concat([
    lenField(1, node),                          // GraphProto.node
    strField(2, `interop_identity_${elements}`), // GraphProto.name
    lenField(11, valueInfo('x', elements)),     // GraphProto.input
    lenField(12, valueInfo('y', elements)),     // GraphProto.output
  ]);
  const opset = varField(2, 13); // OperatorSetIdProto.version (domain "")
  const model = concat([
    varField(1, 8),                             // ModelProto.ir_version
    lenField(7, graph),                         // ModelProto.graph
    lenField(8, opset),                         // ModelProto.opset_import
  ]);
  return model;
}

const isMain = process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const dir = join(dirname(fileURLToPath(import.meta.url)), 'graphs');
  await mkdir(dir, {recursive: true});
  for (const elements of [768, 24576]) {
    const bytes = buildIdentityGraph(elements);
    const file = join(dir, graphFileName(elements));
    await writeFile(file, bytes);
    const sha = createHash('sha256').update(bytes).digest('hex');
    console.log(`${graphFileName(elements)} ${bytes.byteLength} bytes sha256:${sha}`);
  }
}
