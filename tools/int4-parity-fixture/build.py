"""Synthetic INT4 layer-0 V-projection parity fixture builder.

Mirrors the production serial graph ops (onnx-export/quantize.py norm()
and the v projection + KV cut/concat) with plain fp16 MatMul instead of
MatMulNBits, seeded weights, and extra taps (normed, v_pre, v_new).
Emits rows=1 and rows=32 graphs, with and without the RMSNorm, so a
CPU/WASM test can bisect serial-vs-batched divergence at the first
projection (stages S1/S2 of the layer-0 bisect order). Capacity is a
static 128 in the fixture; production uses a free dimension.

Usage: build.py <output-dir>   (requires the `onnx` python package)
"""
import sys
from pathlib import Path

import numpy as np
import onnx as oh
from onnx import TensorProto as T
from onnx import helper as h
from onnx import numpy_helper as nh

F16 = T.FLOAT16
F32 = T.FLOAT
HIDDEN, KV_DIM, HEADS, CHANNELS, CAPACITY, ROWS_MAX = 1536, 512, 8, 64, 128, 32


def build(rows, norm):
    rng = np.random.default_rng(1234)
    norm_w = (1 + 0.05 * rng.standard_normal(HIDDEN)).astype(np.float16)
    v_b = (0.02 * rng.standard_normal((HIDDEN, KV_DIM))).astype(np.float16)
    init = [nh.from_array(v_b, 'v_weight')]
    nodes, counter = [], [0]

    def op(kind, *inputs, **attrs):
        counter[0] += 1
        out = f'v{counter[0]}'
        nodes.append(h.make_node(kind, list(inputs), [out], **attrs))
        return out

    def const(value):
        counter[0] += 1
        name = f'c{counter[0]}'
        init.append(nh.from_array(np.asarray(value), name))
        return name

    def tap(kind, *inputs, name, **attrs):
        nodes.append(h.make_node(kind, list(inputs), [name], **attrs))
        return name

    if norm:
        init.append(nh.from_array(norm_w, 'input_layernorm.weight'))
        fp = op('Cast', 'hidden', to=F32)
        mean = op('ReduceMean', op('Mul', fp, fp), const(np.array([-1], np.int64)),
                  keepdims=1)
        denom = op('Sqrt', op('Add', mean, const(np.float32(1e-6))))
        weighted = op('Mul', op('Div', fp, denom),
                      op('Cast', 'input_layernorm.weight', to=F32))
        current = tap('Cast', weighted, name='normed', to=F16)
    else:
        nodes.append(h.make_node('Identity', ['hidden'], ['normed']))
        current = 'normed'
    tap('MatMul', current, 'v_weight', name='v_pre')
    if rows == 1:
        tap('Reshape', 'v_pre', const(np.array([HEADS, 1, CHANNELS], np.int64)),
            name='v_new')
    else:
        reshaped = op('Reshape', 'v_pre',
                      const(np.array([ROWS_MAX, HEADS, CHANNELS], np.int64)))
        tap('Transpose', reshaped, name='v_new', perm=[1, 0, 2])
    past_cut = op('Slice', 'past_value', const(np.array([rows], np.int64)),
                 const(np.array([CAPACITY], np.int64)), const(np.array([1], np.int64)))
    tap('Concat', past_cut, 'v_new', name='present_value', axis=1)
    vi = lambda name, shape: h.make_tensor_value_info(name, F16, shape)
    graph = h.make_graph(nodes, f'vproj_rows{rows}_{"norm" if norm else "raw"}',
        [vi('hidden', [rows, HIDDEN]), vi('past_value', [HEADS, CAPACITY, CHANNELS])],
        [vi('normed', [rows, HIDDEN]), vi('v_pre', [rows, KV_DIM]),
         vi('v_new', [HEADS, rows, CHANNELS]),
         vi('present_value', [HEADS, CAPACITY, CHANNELS])], init)
    model = h.make_model(graph, ir_version=8,
                         opset_imports=[h.make_opsetid('', 18)])
    model.producer_name = 'int4-parity-fixture'
    return model


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    for rows in (1, ROWS_MAX):
        for norm in (False, True):
            model = build(rows, norm)
            name = f'rows{rows}_{"norm" if norm else "raw"}.onnx'
            (out / name).write_bytes(model.SerializeToString())
            print(name)


if __name__ == '__main__':
    main()
