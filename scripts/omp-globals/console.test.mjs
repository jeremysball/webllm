import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { test } from "node:test";
import { formatWithOptions, inspect } from "node:util";
import { configureConsole, Console } from "./console.ts";

configureConsole(formatWithOptions, inspect);

function capture() {
  let output = "";
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      output += chunk.toString();
      callback();
    },
  });
  return { stream, text: () => output };
}

test("table writes the Bun box OMP parses, including sparse and wide cells", () => {
  const stdout = capture();
  const console = new Console({ stdout: stdout.stream, colorMode: false });
  console.table([{ name: "猫", count: 12 }, { name: "é" }, 7]);
  assert.equal(stdout.text(), [
    "┌─────────┬──────┬───────┬────────┐",
    "│ (index) │ name │ count │ Values │",
    "├─────────┼──────┼───────┼────────┤",
    "│    0    │ '猫' │  12   │        │",
    "│    1    │ 'é'  │       │        │",
    "│    2    │      │       │   7    │",
    "└─────────┴──────┴───────┴────────┘",
    "",
  ].join("\n"));
});

test("table preserves map keys, selected properties, and scalar output", () => {
  const stdout = capture();
  const console = new Console(stdout.stream);
  console.table(new Map([["key", { name: "Ada" }]]));
  console.table([{ name: "Ada", hidden: true }], ["name"]);
  console.table("not tabular");
  assert.equal(stdout.text(), [
    "┌───────────────────┬───────┬─────────────────┐",
    "│ (iteration index) │  Key  │     Values      │",
    "├───────────────────┼───────┼─────────────────┤",
    "│         0         │ 'key' │ { name: 'Ada' } │",
    "└───────────────────┴───────┴─────────────────┘",
    "┌─────────┬───────┐",
    "│ (index) │ name  │",
    "├─────────┼───────┤",
    "│    0    │ 'Ada' │",
    "└─────────┴───────┘",
    "not tabular",
    "",
  ].join("\n"));
});

test("formatted and detached methods route messages to the right streams", () => {
  const stdout = capture();
  const stderr = capture();
  const console = new Console({
    stdout: stdout.stream,
    stderr: stderr.stream,
    colorMode: false,
    groupIndentation: 3,
  });
  const { log } = console;
  console.group("build %d", 7);
  log("%s\n%s", "next", "step");
  console.assert(false, "failed %d", 3);
  console.groupEnd();
  console.dir({ value: "ok" });
  assert.equal(stdout.text(), "build 7\n   next\n   step\n{ value: 'ok' }\n");
  assert.equal(stderr.text(), "   Assertion failed: failed 3\n");
});

test("counts reset and timers retain their label until ended", () => {
  const stdout = capture();
  const stderr = capture();
  const console = new Console(stdout.stream, stderr.stream);
  console.count("items");
  console.count("items");
  console.countReset("items");
  console.count("items");
  console.time("run");
  console.timeLog("run", "step 2");
  console.timeEnd("run");
  console.timeEnd("run");
  assert.match(stdout.text(), /^items: 1\nitems: 2\nitems: 1\nrun: [\d.]+(?:ms|s) step 2\nrun: [\d.]+(?:ms|s)\n$/);
  assert.equal(stderr.text(), "No such label 'run' for console.timeEnd()\n");
});

test("ignoreErrors only absorbs failures from console writes", async () => {
  const failure = new Error("broken destination");
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      queueMicrotask(() => callback(failure));
    },
  });
  const closed = new Promise(resolve => output.once("close", resolve));
  new Console(output).log("message");
  await closed;
  assert.equal(output.errored, failure);
  assert.equal(output.listenerCount("error"), 0);
  const destination = { write: () => { throw failure; } };
  const console = new Console(destination, undefined, false);
  assert.throws(() => console.log("message"), error => error === failure);
});
