"""Make the K2 blockwise INT4 ONNX export and its prefill and decode graphs."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import shutil

import numpy as np
import onnx
from onnx import TensorProto as T, helper as h, numpy_helper as nh

BLOCK = 32
PREFILL_ROWS = 32
F16 = T.FLOAT16
F32 = T.FLOAT


def external(name, dtype, shape, path, offset, size):
    tensor = T(name=name, data_type=dtype, dims=shape, data_location=T.EXTERNAL)
    for key, value in dict(location=path, offset=offset, length=size).items():
        tensor.external_data.add(key=key, value=str(value))
    return tensor


def packed_tensors(name, rows, cols):
    blocks = cols // BLOCK
    size = rows * cols // 2
    return [
        external(name + '.codes', T.UINT8, [rows, blocks, BLOCK // 2], name + '.q4', 0, size),
        external(name + '.scales', F16, [rows, blocks], name + '.q4', size, rows * blocks * 2),
    ]


def pack_weight(source, destination, rows, cols):
    matrix = np.memmap(source, dtype='<f2', mode='r', shape=(rows, cols))
    scales = []
    with destination.open('wb') as out:
        for start in range(0, rows, 128):
            values = matrix[start:start+128].astype(np.float32).reshape(-1, BLOCK)
            scale = (np.abs(values).max(axis=1) / 7).astype('<f2')
            scale[scale == 0] = 1
            code = np.clip(np.floor(values / scale[:, None].astype(np.float32) + 0.5) + 8, 0, 15).astype('u1')
            out.write((code[:, ::2] | (code[:, 1::2] << 4)).tobytes())
            scales.append(scale.tobytes())
        out.writelines(scales)


def qmatmul(x, weight, y, rows, cols):
    return h.make_node('MatMulNBits', [x, weight+'.codes', weight+'.scales'], [y],
                       domain='com.microsoft', K=cols, N=rows, bits=4, block_size=BLOCK)


def browser_graphs():
    graphs = make_graphs(1)
    graphs['prefill'] = make_graphs(PREFILL_ROWS)['layer']
    graphs['prefillLast'] = make_graphs(PREFILL_ROWS, last=True)['layer']
    return graphs


def make_graphs(rows, last=False):
    # Keep each layer small enough to compile independently. Grouped attention
    # uses [8 KV heads, 4 query heads per group, 64 channels] without repeating KV.
    nodes, init, graphs = [], [], {}
    def op(kind, *args, output=None, **attrs):
        output = output or f'{kind}_{len(nodes)}'
        nodes.append(h.make_node(kind, list(args), [output], **attrs))
        return output
    def constant(value, dtype):
        name = 'const_' + str(len(init))
        init.append(nh.from_array(np.asarray(value, dtype=dtype), name))
        return name
    def reshape(x, shape):
        return op('Reshape', x, constant(shape, np.int64))
    def cut(x, axis, start, end, output=None):
        return op('Slice', x, constant([start], np.int64),
                  constant([end], np.int64), constant([axis], np.int64),
                  output=output)
    def norm(x, path):
        init.append(external(path, F16, [1536], path, 0, 3072))
        fp = op('Cast', x, to=F32)
        mean = op('ReduceMean', op('Mul', fp, fp), constant([-1], np.int64), keepdims=1)
        denom = op('Sqrt', op('Add', mean, constant(1e-6, np.float32)))
        return op('Cast', op('Mul', op('Div', fp, denom), op('Cast', path, to=F32)), to=F16)
    def projection(x, name, rows, cols):
        init.extend(packed_tensors(name, rows, cols))
        output = name + '.output'
        nodes.append(qmatmul(x, name, output, rows, cols))
        return output
    def rope(x):
        half = op('Concat', op('Neg', cut(x, -1, 32, 64)), cut(x, -1, 0, 32), axis=-1)
        return op('Add', op('Mul', x, 'cos'), op('Mul', half, 'sin'))
    def save(name, inputs, outputs):
        vi = lambda item: h.make_tensor_value_info(item[0], F16, item[1])
        graph = h.make_graph(nodes, name, list(map(vi, inputs)), list(map(vi, outputs)), init)
        model = h.make_model(graph, ir_version=8, opset_imports=[h.make_opsetid('', 18), h.make_opsetid('com.microsoft', 1)])
        key = name.removesuffix('.onnx')
        graphs[key] = base64.b64encode(model.SerializeToString()).decode()
        nodes.clear()
        init.clear()

    hidden = norm('hidden', 'input_layernorm.weight')
    def project(name, width, groups):
        y = projection(hidden, 'self_attn.' + name + '_proj.weight',
                       width, 1536)
        if rows == 1:
            y = reshape(y, [8, groups, 64])
            return y if name == 'v' else rope(y)
        # Apply one rotation per token, then group queries by KV head.
        y = reshape(y, [rows, 8 * groups, 64])
        if name != 'v':
            y = rope(y)
        if groups == 1:
            return op('Transpose', y, perm=[1, 0, 2])
        y = reshape(y, [rows, 8, groups, 64])
        y = op('Transpose', y, perm=[1, 0, 2, 3])
        return reshape(y, [8, rows * groups, 64])

    q = project('q', 2048, 4)
    k = project('k', 512, 1)
    v = project('v', 512, 1)
    for kind, new in [('key', k), ('value', v)]:
        # Absolute positions are encoded in Q and K. Keep the valid suffix in
        # order; the caller masks the unused prefix, including during prefill.
        past = cut('past_' + kind, 1, rows, 2147483647)
        nodes.append(h.make_node('Concat', [past, new], ['present_' + kind], axis=1))
    scores = op('MatMul', q, op('Transpose', 'present_key', perm=[0, 2, 1]))
    scores = op('Add', op('Mul', scores, constant(0.125, np.float16)), 'mask')
    probs = op('Cast', op('Softmax', op('Cast', scores, to=F32), axis=-1), to=F16)
    attn = op('MatMul', probs, 'present_value')
    if rows > 1:
        attn = reshape(attn, [8, rows, 4, 64])
        attn = op('Transpose', attn, perm=[1, 0, 2, 3])
    attn = reshape(attn, [rows, 2048])
    hidden = op('Add', 'hidden', projection(attn, 'self_attn.o_proj.weight', 1536, 2048))
    post = norm(hidden, 'post_attention_layernorm.weight')
    gate = projection(post, 'mlp.gate_proj.weight', 5120, 1536)
    up = projection(post, 'mlp.up_proj.weight', 5120, 1536)
    product = op('Mul', op('Mul', gate, op('Sigmoid', gate)), up)
    down = projection(product, 'mlp.down_proj.weight', 1536, 5120)
    if last:
        # Keep the decode head and its weights shared. Only the last
        # real prompt row crosses the layer/head boundary.
        cut(op('Add', hidden, down), 0, rows - 1, rows, output='output')
    else:
        op('Add', hidden, down, output='output')
    kv = [8, 'capacity', 64]
    rotation = [64] if rows == 1 else [rows, 1, 64]
    mask = ['capacity'] if rows == 1 else [rows * 4, 'capacity']
    save('layer.onnx', [('hidden', [rows, 1536]), ('cos', rotation),
                        ('sin', rotation), ('mask', mask),
                        ('past_key', kv), ('past_value', kv)],
         [('output', [1 if last else rows, 1536]),
          ('present_key', kv), ('present_value', kv)])
    if rows > 1:
        return graphs
    logits = projection(norm('hidden', 'model.model.norm.weight'), 'model.lm_head.weight', 64256, 1536)
    save('head.onnx', [('hidden',[1,1536])], [(logits,[1,64256])])
    return graphs


def export(source, dest):
    if source.resolve() == dest.resolve():
        raise ValueError("Choose a separate destination for the INT4 export")
    dest.mkdir(parents=True, exist_ok=True)
    model = onnx.load(source/'model.onnx', load_external_data=False)
    graph = model.graph
    weights = {t.name: t for t in graph.initializer}
    transposes = {n.output[0]: n.input[0] for n in graph.node if n.op_type == 'Transpose' and n.input[0] in weights}
    specs, nodes, tensors = {}, [], []
    for node in graph.node:
        if node.output[0] in transposes:
            continue
        if node.op_type == 'MatMul' and node.input[1] in transposes:
            path = transposes[node.input[1]]
            rows, cols = weights[path].dims
            assert cols % BLOCK == 0 and weights[path].data_type == F16
            out = dest/(path+'.q4')
            pack_weight(source/path, out, rows, cols)
            specs[path] = [rows, cols, hashlib.sha256(out.read_bytes()).hexdigest()]
            tensors.extend(packed_tensors(path, rows, cols))
            nodes.append(qmatmul(node.input[0], path, node.output[0], rows, cols))
        else:
            nodes.append(node)
    assert len(specs) == 197
    for name, tensor in weights.items():
        if name not in specs:
            tensors.append(tensor)
            if tensor.data_location == T.EXTERNAL:
                shutil.copyfile(source/name, dest/name)
    rope = next(nh.to_array(n.attribute[0].t).flatten().tolist() for n in graph.node if n.output[0]=='onnx::Expand_316')
    factor = next(float(nh.to_array(n.attribute[0].t)) for n in graph.node if n.name=='/rotary_emb/Constant_10')
    del graph.node[:], graph.initializer[:]
    graph.node.extend(nodes)
    graph.initializer.extend(tensors)
    model.opset_import.add(domain='com.microsoft', version=1)
    (dest/'model.onnx').write_bytes(model.SerializeToString())
    for name in ['tokenizer.json','tokenizer_config.json']:
        shutil.copyfile(source/name, dest/name)
    graphs = browser_graphs()
    layout = dict(weights=specs, rope=rope, factor=factor, graphs=graphs,
                  prefillRows=PREFILL_ROWS)
    (dest/'layout.json').write_text(json.dumps(layout, separators=(',', ':')))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    export(args.source, args.destination)
