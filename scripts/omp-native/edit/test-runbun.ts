import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const source = process.env.OMP_RUNBUN_SOURCE;
if (!source || !process.env.OMP_EDIT_WASM) {
  throw new Error("Set OMP_RUNBUN_SOURCE and OMP_EDIT_WASM");
}
const runbun = resolve(source);
const worker = join(runbun, "apps/playground/src/worker/node");
const test = join(import.meta.dir, "edit.test.mjs");
const dir = await mkdtemp(join(tmpdir(), "omp-edit-vfs-"));
try {
  const result = await Bun.build({
    entrypoints: [test],
    outdir: dir,
    target: "node",
    format: "esm",
    naming: "[name].mjs",
    define: { "import.meta.env.BASE_URL": '"/"' },
    plugins: [{
      name: "runbun-vfs",
      setup(build) {
        build.onResolve({ filter: /^node:wasi$/ }, () => ({
          path: join(worker, "wasi.ts"),
        }));
        build.onResolve({ filter: /^node:fs$/ }, (args) =>
          args.importer === test ? { path: join(worker, "fs.ts") } : undefined);
        build.onResolve({ filter: /^@runbun\/vfs$/ }, () => ({
          path: join(runbun, "packages/vfs/vfs.ts"),
        }));
        build.onResolve({ filter: /^@runbun\/vfs\/sysHost$/ }, () => ({
          path: join(runbun, "packages/vfs/sysHost.ts"),
        }));
      },
    }],
  });
  if (!result.success) {
    throw new AggregateError(result.logs, "test bundle failed");
  }
  const child = Bun.spawn([
    "node", "--test", "--test-timeout=6500", join(dir, "edit.test.mjs"),
  ], {
    stdout: "inherit", stderr: "inherit",
  });
  process.exitCode = await child.exited;
} finally {
  await rm(dir, { recursive: true, force: true });
}
