import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  countTokens,
  Encoding,
  MessageCounter,
  ThinkingReplay,
  truncateToTokens,
} from "../../../public/components/omp-native/tokens.ts";

const [wasm, source] = process.argv.slice(2);
assert.ok(wasm && source, "bun test.mjs WASM_PATH OMP_V19_SOURCE");
globalThis.ompNativeTokenizerWasm = await WebAssembly.compile(
  await readFile(wasm),
);
const readFixture = async (name) => JSON.parse(
  await readFile(join(source, "crates/natives", name), "utf8"),
);
let cases = 0;
for (const [encoding, fixture] of [
  [Encoding.O200kBase, "o200k_base"],
  [Encoding.Cl100kBase, "cl100k_base"],
  [Encoding.Qwen3, "qwen3"],
  [Encoding.DeepSeekV3, "deepseek3"],
  [Encoding.KimiK2, "kimi_k2"],
  [Encoding.Glm5, "glm5"],
  [Encoding.Qwen2, "qwen2"],
  [Encoding.MiniMax, "minimax"],
  [Encoding.Llama4, "llama4"],
  [Encoding.Gemma3, "gemma3"],
  [Encoding.Jev, "jev"],
]) {
  for (const { text, count, ids } of
    (await readFixture(`fixtures/${fixture}.json`)).cases) {
    assert.equal(countTokens(text, encoding), count ?? ids.length,
      `${encoding}: ${JSON.stringify(text)}`);
    cases++;
  }
}
const claude = "src/utok/claude/testdata";
for (const { text, v3, v4_7, v5 } of
  await readFixture(`${claude}/fixtures.json`)) {
  assert.equal(countTokens(text, Encoding.ClaudeV3), v3 - 7);
  assert.equal(countTokens(text, Encoding.ClaudeV47), v4_7 - 11);
  assert.equal(countTokens(text, Encoding.ClaudeV5), v5 - 6);
  cases += 3;
}
for (const { text, count } of
  await readFixture(`${claude}/sonnet5_live.json`)) {
  assert.equal(countTokens(text, Encoding.ClaudeV5Sonnet), count - 6);
  cases++;
}

// Pinned gemma4.rs tokenizer.json and gemini4.rs billing-rule witnesses.
assert.equal(countTokens("你好，世界！ 👩🏽\u200d💻", Encoding.Gemma4), 9);
assert.equal(countTokens("<bos><eos>", Encoding.Gemma4), 2);
assert.equal(countTokens(" \n\t\u3000", Encoding.Gemini4), 0);
assert.equal(countTokens("\n".repeat(30) + "Hello world", Encoding.Gemini4), 2);
assert.equal(countTokens("\n".repeat(31) + "Hello world", Encoding.Gemini4), 3);
cases += 5;

assert.equal(countTokens(["he", "llo"]), 2);
assert.equal(countTokens("hello"), 1);
assert.equal(countTokens("\ud800hello"), countTokens("\ufffdhello"));
const longText = "1".repeat(266_240);
assert.equal(countTokens(longText, Encoding.Jev), 266_240);
assert.equal(truncateToTokens("ություն!e\u0301 xxxxxxxxxxxx", 1), 7);
const cutoff = "1".repeat(31_999) + "SELECTING! more text follows here";
assert.equal(truncateToTokens(cutoff, 32_000), 32_005);

const counter = new MessageCounter({
  demote: (thinking) => `[${thinking}]`,
  frame: (data) => data.length,
  image: (image) => image.cost,
  keepsThinking: (signature) => signature === "hello",
  json: (value) => JSON.stringify(value, (_, item) =>
    typeof item === "bigint" ? item.toString() : item),
});
const plan = {
  thinking: ThinkingReplay.SignatureGated,
  signatures: true,
  redacted: false,
  serverTools: false,
  reasoningTokens: 2,
  outputFloor: 100,
  keepsAbandonedSignatures: false,
};
const assistant = {
  role: "assistant",
  stopReason: "stop",
  content: [
    { type: "thinking", thinking: "hello world", thinkingSignature: "hello" },
    { type: "toolCall", name: "edit", arguments: { a: 1n } },
  ],
};
// A completed tool turn keeps its output floor. An abandoned turn doesn't.
assert.equal(counter.count({ ...assistant, stopReason: "toolUse" }, plan), 100);
assert.equal(counter.count(assistant, plan), 11);
assert.equal(counter.count({ ...assistant, stopReason: "error",
  content: [assistant.content[0]] }, plan), 5);
assert.equal(counter.count({ ...assistant, content: [
  { type: "thinking", thinking: "hello world", thinkingSignature: "other" },
] }, plan), 2);
assert.equal(counter.count({ role: "user", content: [
  { type: "text", text: "hello world" }, { type: "image", cost: 90 },
] }), 92);
assert.equal(counter.count({ role: "compactionSummary", summary: "summary",
  retainedPrompts: [{ text: "retained" }],
  blocks: [{ type: "text", text: "answer" }, { type: "frame", data: "png" }],
  images: [{ data: "ignored in favor of blocks" }],
}), 7);
console.log(`Verified ${cases} pinned golden counts across all 17 families, ` +
  "UTF-16 truncation, and message accounting.");
