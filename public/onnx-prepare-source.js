import { readInt4PackSource } from './components/int4-pack-preference.ts';
import { selectedONNXSource, usesPackedInt4 } from './onnx-source.js';

export function captureONNXPreparationSource(id) {
  const source = selectedONNXSource();
  if (id !== 'k2-onnx-int4' || !usesPackedInt4(source)) return source;
  const { preference, message } = readInt4PackSource();
  if (!preference) throw new Error(message);
  return preference.kind === 'https'
    ? { ...source, packedMirror: preference.prefix } : source;
}
