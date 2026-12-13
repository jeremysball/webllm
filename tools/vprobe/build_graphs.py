"""Build layer-0 V-projection probe graphs (real INT4 + controls).

Arms, each at rows=1 and rows=32, raw (no norm) and norm (production
RMSNorm ops), capacity 128 static, taps normed/v_pre/v_new/present_value
mirroring tools/int4-parity-fixture/build.py exactly except the V
projection:

  seeded     plain fp16 MatMul, seeded weights (the 6bb4171 fixture arm,
             imported from tools/int4-parity-fixture/build.py unchanged)
  fp16deq    plain fp16 MatMul whose matrix is the dequantization of the
             real production layer-0 V packed weights (same weights the
             INT4 arm consumes, unpacked here in Python)
  int4       production MatMulNBits (domain com.microsoft, K=1536,
             N=512, bits=4, block_size=32) with the real packed codes and
             scales sliced byte-exactly from the export .q4 file
  int4corrupt  int4 with both nibbles flipped (^= 0x88) in the first 64
             code bytes of row 0; must fail the frozen tolerance

Also emits projection-only timing graphs (fp16deq/int4 x rows 1/32) and
aux files for the independent JS reference: the raw packed .q4, the
production layer-0 input_layernorm weight, the seeded weights extracted
from the seeded graph initializers, and the Python-unpacked dequantized
matrix (fp16) for cross-implementation unpack comparison.

The packed file is verified against onnx-export layout.json (shape and
SHA-256) before anything is built; a mismatch aborts.

Usage: build_graphs.py --out DIR [--export-dir DIR]
Export dir defaults to $VPROBE_EXPORT_DIR, else this repo's
onnx-export/k2-horizon-0.9b-int4 if it contains the .q4 files, else the
main checkout's onnx-export/k2-horizon-0.9b-int4 (read-only).
"""
import argparse
import hashlib
import importlib.util
import json
import os
import sys
from pathlib import Path

import numpy as np
import onnx as oh
from onnx import TensorProto as T
from onnx import helper as h
from onnx import numpy_helper as nh

F16, F32, U8 = T.FLOAT16, T.FLOAT, T.UINT8
HIDDEN, KV_DIM, HEADS, CHANNELS, CAPACITY = 1536, 512, 8, 64, 128
BLOCK = 32
ROWS_MAX = 32
V_KEY = 'model.model.layers.0.self_attn.v_proj.weight'
NORM_KEY = 'model.model.layers.0.input_layernorm.weight'
REPO = Path(__file__).resolve().parents[2]


def find_export(explicit):
    candidates = []
    if explicit:
        candidates.append(Path(explicit))
    if os.environ.get('VPROBE_EXPORT_DIR'):
        candidates.append(Path(os.environ['VPROBE_EXPORT_DIR']))
    candidates.append(REPO / 'onnx-export/k2-horizon-0.9b-int4')
    # Main checkout when REPO is a linked worktree (<main>/.worktrees/<name>).
    candidates.append(REPO.parent.parent / 'onnx-export/k2-horizon-0.9b-int4')
    for cand in candidates:
        if (cand / (V_KEY + '.q4')).is_file() and (cand / 'layout.json').is_file():
            return cand
    raise SystemExit(f'export dir with {V_KEY}.q4 not found in {candidates}')


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def load_seeded_builder():
    path = REPO / 'tools/int4-parity-fixture/build.py'
    spec = importlib.util.spec_from_file_location('seeded_fixture', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def build_graph(kind, rows, norm, ctx):
    """ctx: dict with packed bytes parts / dequant matrix / seeded model."""
    nodes, init, counter = [], [], [0]

    def op(kind_, *inputs, **attrs):
        counter[0] += 1
        out = f'v{counter[0]}'
        nodes.append(h.make_node(kind_, list(inputs), [out], **attrs))
        return out

    def const(value):
        counter[0] += 1
        name = f'c{counter[0]}'
        init.append(nh.from_array(np.asarray(value), name))
        return name

    def tap(kind_, *inputs, name, **attrs):
        nodes.append(h.make_node(kind_, list(inputs), [name], **attrs))
        return name

    if norm:
        init.append(nh.from_array(ctx['norm_w_by_kind'][kind],
                                  'input_layernorm.weight'))
        fp = op('Cast', 'hidden', to=F32)
        mean = op('ReduceMean', op('Mul', fp, fp),
                  const(np.array([-1], np.int64)), keepdims=1)
        denom = op('Sqrt', op('Add', mean, const(np.float32(1e-6))))
        weighted = op('Mul', op('Div', fp, denom),
                      op('Cast', 'input_layernorm.weight', to=F32))
        current = tap('Cast', weighted, name='normed', to=F16)
    else:
        nodes.append(h.make_node('Identity', ['hidden'], ['normed']))
        current = 'normed'

    if kind == 'seeded':
        tap('MatMul', current, 'v_weight_seed', name='v_pre')
    elif kind == 'fp16deq':
        tap('MatMul', current, 'v_dequant_T', name='v_pre')
    elif kind in ('int4', 'int4corrupt'):
        nodes.append(h.make_node(
            'MatMulNBits',
            [current, 'v_codes', 'v_scales'], ['v_pre'],
            domain='com.microsoft', K=HIDDEN, N=KV_DIM, bits=4,
            block_size=BLOCK))
    else:
        raise ValueError(kind)

    if rows == 1:
        tap('Reshape', 'v_pre',
            const(np.array([HEADS, 1, CHANNELS], np.int64)), name='v_new')
    else:
        reshaped = op('Reshape', 'v_pre',
                      const(np.array([ROWS_MAX, HEADS, CHANNELS], np.int64)))
        tap('Transpose', reshaped, name='v_new', perm=[1, 0, 2])
    past_cut = op('Slice', 'past_value',
                  const(np.array([rows], np.int64)),
                  const(np.array([CAPACITY], np.int64)),
                  const(np.array([1], np.int64)))
    tap('Concat', past_cut, 'v_new', name='present_value', axis=1)
    vi = lambda name, shape: h.make_tensor_value_info(name, F16, shape)
    graph = h.make_graph(
        nodes, f'vprobe_{kind}_rows{rows}_{"norm" if norm else "raw"}',
        [vi('hidden', [rows, HIDDEN]),
         vi('past_value', [HEADS, CAPACITY, CHANNELS])],
        [vi('normed', [rows, HIDDEN]), vi('v_pre', [rows, KV_DIM]),
         vi('v_new', [HEADS, rows, CHANNELS]),
         vi('present_value', [HEADS, CAPACITY, CHANNELS])], init)
    model = h.make_model(graph, ir_version=8,
                         opset_imports=[h.make_opsetid('', 18),
                                        h.make_opsetid('com.microsoft', 1)])
    model.producer_name = 'vprobe'
    return model


def timing_graph(kind, rows, ctx):
    if kind == 'fp16deq':
        node = h.make_node('MatMul', ['hidden', 'v_dequant_T'], ['y'])
        init = [nh.from_array(ctx['dequant_T'], 'v_dequant_T')]
        opsets = [h.make_opsetid('', 18)]
    else:
        node = h.make_node('MatMulNBits', ['hidden', 'v_codes', 'v_scales'],
                           ['y'], domain='com.microsoft', K=HIDDEN,
                           N=KV_DIM, bits=4, block_size=BLOCK)
        init = [nh.from_array(ctx['codes4'], 'v_codes'),
                nh.from_array(ctx['scales2'], 'v_scales')]
        opsets = [h.make_opsetid('', 18), h.make_opsetid('com.microsoft', 1)]
    vi = lambda name, shape: h.make_tensor_value_info(name, F16, shape)
    graph = h.make_graph([node], f'vprobe_timing_{kind}_rows{rows}',
                         [vi('hidden', [rows, HIDDEN])],
                         [vi('y', [rows, KV_DIM])], init)
    model = h.make_model(graph, ir_version=8, opset_imports=opsets)
    model.producer_name = 'vprobe'
    return model


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', required=True)
    parser.add_argument('--export-dir')
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    export = find_export(args.export_dir)
    layout = json.loads((export / 'layout.json').read_text())
    rows_l, cols_l, hash_l = layout['weights'][V_KEY]
    assert (rows_l, cols_l) == (KV_DIM, HIDDEN), (rows_l, cols_l)
    packed = (export / (V_KEY + '.q4')).read_bytes()
    blocks = HIDDEN // BLOCK
    codes_bytes = KV_DIM * HIDDEN // 2
    scales_bytes = KV_DIM * blocks * 2
    assert len(packed) == codes_bytes + scales_bytes, len(packed)
    digest = sha256(packed)
    assert digest == hash_l, f'packed sha256 {digest} != layout {hash_l}'
    codes = np.frombuffer(packed[:codes_bytes], dtype=np.uint8)
    scales = np.frombuffer(packed[codes_bytes:], dtype='<f2')
    codes4 = codes.reshape(KV_DIM, blocks, BLOCK // 2)
    scales2 = scales.reshape(KV_DIM, blocks)
    # Python unpack (independent of the JS reference unpack).
    lo = (codes4 & 0xf).astype(np.float32)
    hi = ((codes4 >> 4) & 0xf).astype(np.float32)
    interleaved = np.empty((KV_DIM, blocks, BLOCK), np.float32)
    interleaved[:, :, 0::2] = lo
    interleaved[:, :, 1::2] = hi
    deq = ((interleaved - 8) * scales2[:, :, None].astype(np.float32)) \
        .reshape(KV_DIM, HIDDEN).astype('<f2')
    scale_max_ratio = float(
        (np.abs(deq.reshape(KV_DIM, blocks, BLOCK).astype(np.float32))
         / scales2[:, :, None].astype(np.float32)).max())
    norm_w_prod = np.frombuffer((export / NORM_KEY).read_bytes(),
                                dtype='<f2').copy()
    assert norm_w_prod.shape == (HIDDEN,)

    seeded = load_seeded_builder()
    seeded_model = seeded.build(1, True)
    seeded_init = {t.name: nh.to_array(t) for t in seeded_model.graph.initializer}
    seeded_v = seeded_init['v_weight']          # [HIDDEN, KV_DIM] fp16
    seeded_norm = seeded_init['input_layernorm.weight']

    corrupt = bytearray(packed[:codes_bytes])
    for j in range(64):
        corrupt[j] ^= 0x88
    corrupt4 = np.frombuffer(bytes(corrupt), dtype=np.uint8) \
        .reshape(KV_DIM, blocks, BLOCK // 2)

    ctx = {
        'base_init': [],
        'norm_w_by_kind': {
            'seeded': seeded_norm,
            'fp16deq': norm_w_prod,
            'int4': norm_w_prod,
            'int4corrupt': norm_w_prod,
        },
        'dequant_T': np.ascontiguousarray(deq.T),   # [HIDDEN, KV_DIM]
        'codes4': codes4, 'scales2': scales2,
    }
    ctx['seeded_init'] = [
        nh.from_array(seeded_v, 'v_weight_seed')]

    manifest = {'exportDir': str(export), 'layoutHash': hash_l,
                'packedSha256': digest, 'packedBytes': len(packed),
                'rows': KV_DIM, 'cols': HIDDEN, 'block': BLOCK,
                'scaleMaxAbsRatio': scale_max_ratio,
                'zeroScales': int((scales2 == 0).sum()),
                'codeMinMax': [int(codes.min()), int(codes.max())],
                'graphs': {}, 'aux': {}}
    # Aux files for the independent JS reference.
    aux = {
        'packed_v.q4': packed,
        'norm_prod.fp16.bin': norm_w_prod.tobytes(),
        'seeded_v_weight.fp16.bin': seeded_v.tobytes(),   # [K,N] row-major
        'seeded_norm.fp16.bin': seeded_norm.tobytes(),
        'dequant_v.fp16.bin': deq.tobytes(),              # [N,K] row-major
    }
    for name, data in aux.items():
        (out / name).write_bytes(data)
        manifest['aux'][name] = {'sha256': sha256(data), 'bytes': len(data)}

    for kind in ('seeded', 'fp16deq', 'int4', 'int4corrupt'):
        for rows in (1, ROWS_MAX):
            for norm in (False, True):
                # Per-kind initializers are appended inside build via ctx
                # trick: simpler to build then patch initializers.
                model = build_graph(kind, rows, norm, ctx)
                g = model.graph
                extra = []
                if kind == 'seeded':
                    extra.append(nh.from_array(seeded_v, 'v_weight_seed'))
                elif kind == 'fp16deq':
                    extra.append(nh.from_array(
                        np.ascontiguousarray(deq.T), 'v_dequant_T'))
                elif kind == 'int4':
                    extra.append(nh.from_array(codes4, 'v_codes'))
                    extra.append(nh.from_array(scales2, 'v_scales'))
                else:
                    extra.append(nh.from_array(corrupt4, 'v_codes'))
                    extra.append(nh.from_array(scales2, 'v_scales'))
                g.initializer.extend(extra)
                oh.checker.check_model(model)
                blob = model.SerializeToString()
                name = f'{kind}_rows{rows}_{"norm" if norm else "raw"}.onnx'
                (out / name).write_bytes(blob)
                manifest['graphs'][name] = {
                    'sha256': sha256(blob), 'bytes': len(blob),
                    'kind': kind, 'rows': rows, 'norm': norm,
                    'capacity': CAPACITY}
    for kind in ('fp16deq', 'int4'):
        for rows in (1, ROWS_MAX):
            model = timing_graph(kind, rows, ctx)
            oh.checker.check_model(model)
            blob = model.SerializeToString()
            name = f'timing_{kind}_rows{rows}.onnx'
            (out / name).write_bytes(blob)
            manifest['graphs'][name] = {
                'sha256': sha256(blob), 'bytes': len(blob),
                'kind': f'timing-{kind}', 'rows': rows, 'norm': None,
                'capacity': None}
    manifest['versions'] = {'onnx': oh.__version__,
                            'numpy': np.__version__}
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=1))
    print(f'packed verified sha256={digest[:16]} export={export}')
    print(f'wrote {len(manifest["graphs"])} graphs to {out}')


if __name__ == '__main__':
    main()
