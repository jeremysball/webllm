"""Export the official dense K2 Horizon 0.9B checkpoint with explicit KV tensors."""
import argparse
import gc
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
from transformers import AutoModelForCausalLM, AutoTokenizer


class TensorCache:
    def __init__(self, tensors):
        self.past = tensors
        self.present = []

    def update(self, key, value, layer, cache_kwargs=None):
        key = torch.cat((self.past[2 * layer], key), dim=2)
        value = torch.cat((self.past[2 * layer + 1], value), dim=2)
        self.present.extend((key, value))
        return key, value


class Decoder(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, input_ids, position_ids, attention_mask, *past):
        backbone = self.model.model
        hidden = backbone.embed_tokens(input_ids)
        rotary = backbone.rotary_emb(hidden, position_ids)
        cache = TensorCache(past)
        for layer in backbone.layers:
            hidden = layer(
                hidden,
                position_embeddings=rotary,
                attention_mask=attention_mask,
                position_ids=position_ids,
                past_key_values=cache,
                cache_position=position_ids[0],
            )
        logits = self.model.lm_head(backbone.norm(hidden[:, -1:, :]))
        return (logits, *cache.present)


def inputs(tokens, past_length, layers):
    positions = torch.arange(past_length, past_length + len(tokens))[None, :]
    keys = torch.arange(past_length + len(tokens))
    mask = torch.zeros((1, 1, len(tokens), len(keys)), dtype=torch.float16)
    mask.masked_fill_(keys > positions[:, :, None], torch.finfo(mask.dtype).min)
    past = tuple(torch.zeros((1, 8, past_length, 64), dtype=torch.float16) for _ in range(2 * layers))
    return (torch.tensor([tokens]), positions, mask, *past)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    torch.set_num_threads(4)
    model = AutoModelForCausalLM.from_pretrained(
        args.checkpoint, trust_remote_code=True, local_files_only=True,
        dtype=torch.float16, attn_implementation="eager",
    ).eval()
    decoder = Decoder(model)
    layers = model.config.num_hidden_layers
    names = [f"{layer}.{kind}" for layer in range(layers) for kind in ("key", "value")]
    input_names = ["input_ids", "position_ids", "attention_mask", *("past." + name for name in names)]
    output_names = ["logits", *("present." + name for name in names)]
    axes = {
        "input_ids": {1: "sequence"},
        "position_ids": {1: "sequence"},
        "attention_mask": {2: "sequence", 3: "total_sequence"},
        **{"past." + name: {2: "past_sequence"} for name in names},
        **{"present." + name: {2: "total_sequence"} for name in names},
    }

    tokenizer = AutoTokenizer.from_pretrained(args.checkpoint, local_files_only=True)
    tokenizer.save_pretrained(args.output)
    tokens = tokenizer.encode("The sky is blue because", add_special_tokens=False)
    export_inputs = inputs(tokens[:3], 2, layers)
    prefill_inputs = inputs(tokens, 0, layers)
    path = args.output / "model.onnx"
    with torch.inference_mode():
        reference = model(torch.tensor([tokens]), use_cache=True, logits_to_keep=1)
        expected_prefill = reference.logits.float().numpy()
        next_token = int(reference.logits.argmax())
        expected_decode = model(
            torch.tensor([[next_token]]), past_key_values=reference.past_key_values,
            use_cache=True, logits_to_keep=1,
        ).logits.float().numpy()
        del reference
        print("Exporting FP16 decoder", flush=True)
        torch.onnx.export(
            decoder, export_inputs, str(path), input_names=input_names, output_names=output_names,
            dynamic_axes=axes, opset_version=18, dynamo=False, external_data=True,
            do_constant_folding=False,
        )
    del decoder, model
    gc.collect()

    print("Validating prefill and cached decode in ONNX Runtime", flush=True)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
    actual = session.run(None, dict(zip(input_names, (tensor.numpy() for tensor in prefill_inputs))))
    assert actual[0].argmax() == expected_prefill.argmax(), "Prefill next-token mismatch"
    np.testing.assert_allclose(actual[0], expected_prefill, rtol=0.025, atol=0.10)
    decode_inputs = [tensor.numpy() for tensor in inputs([next_token], len(tokens), layers)[:3]]
    decoded = session.run(None, dict(zip(input_names, [*decode_inputs, *actual[1:]])))
    assert decoded[0].argmax() == expected_decode.argmax(), "Cached decode next-token mismatch"
    np.testing.assert_allclose(decoded[0], expected_decode, rtol=0.025, atol=0.10)
    print("Prefill and cached decode matched PyTorch.", flush=True)


if __name__ == "__main__":
    main()
