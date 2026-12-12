import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
// Gate A may inspect a candidate checkout. Never execute that checkout's scripts.
const native = fileURLToPath(new URL("../omp-native/", import.meta.url));
const bridges = ["terminal", "edit", "highlight", "shell", "tokenizer"];
const test = "upstream::tests::validate_source";

export async function validateNativeTransforms({ sourceRoot, version }) {
  if (typeof sourceRoot !== "string" || !sourceRoot ||
      typeof version !== "string" || !version) {
    throw new Error("Native validation needs a verified OMP source root and version");
  }
  const env = {
    ...process.env,
    OMP_V19_SOURCE: resolve(sourceRoot),
    OMP_UPSTREAM_VERSION: version,
  };
  const scratch = await mkdtemp(join(tmpdir(), "omp-native-transforms-"));
  const results = [];
  try {
    for (const bridge of bridges) {
      const cwd = bridge === "terminal" ? native : join(native, bridge);
      const binary = join(scratch, bridge);
      const out = join(scratch, `${bridge}-out`);
      await mkdir(out);
      try {
        await run("rustc", ["--edition=2024", "--test", "build.rs", "-o", binary],
          { cwd, timeout: 30_000 });
        const { stdout } = await run(binary, ["--exact", test, "--color=never"], {
          cwd,
          timeout: 15_000,
          env: { ...env, OUT_DIR: out },
        });
        if (!stdout.split("\n").includes(`test ${test} ... ok`)) {
          throw new Error(`Expected the executed check ${test}`);
        }
        results.push(bridge);
      } catch (error) {
        const detail = [error.stderr, error.stdout].filter(Boolean).join("\n")
          .split("\n").filter(line => !line.startsWith("cargo:")).join("\n").trim();
        throw new Error(`${bridge} native source validation failed: ` +
          (detail || error.message));
      }
    }
    return results;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
