import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pin from "../omp-compat/upstream.json" with { type: "json" };
import { browserPlatformPlugin } from "./platform.mjs";
import { validateBrowserTransforms } from "./transforms.mjs";

const { version, commit, sha256 } = pin;
const sourceURL = `https://codeload.github.com/can1357/oh-my-pi/tar.gz/${commit}`;
const bunVersion = "1.4.5";
const rustToolchain = "nightly-2026-11-08";
const wasiSdkVersion = "27.0";
const repo = fileURLToPath(new URL("../../", import.meta.url));
const entry = "dist/cli.js";

async function isExistingRelease(output) {
  const path = await lstat(output).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!path) return false;
  const { entry: oldEntry, files } = path.isDirectory()
    ? JSON.parse(await readFile(join(output, "manifest.json"), "utf8"))
    : {};
  if (oldEntry !== entry || !Array.isArray(files) || !files.includes(entry)) {
    throw new Error(`Refusing to replace an unrelated path: ${output}`);
  }
  return true;
}

async function run(cmd, cwd, env = process.env) {
  const child = Bun.spawn(cmd, { cwd, env, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  const code = await child.exited;
  if (code !== 0) throw new Error(`${cmd.join(" ")} exited with status ${code}`);
}

async function extractSource(scratch) {
  const archive = process.env.OMP_CLI_SOURCE_ARCHIVE ?? join(scratch, "source.tar.gz");
  if (!process.env.OMP_CLI_SOURCE_ARCHIVE) {
    const response = await fetch(sourceURL);
    if (!response.ok) throw new Error(`Download OMP ${version}: HTTP ${response.status}`);
    await Bun.write(archive, response);
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest("hex") !== sha256) throw new Error(`OMP source archive SHA-256 mismatch: ${archive}`);
  const source = join(scratch, "upstream");
  await mkdir(source);
  await run(["tar", "-xzf", resolve(archive), "--strip-components=1", "-C", source], scratch);
  return source;
}

async function compileNative(source, output, scratch, wasiSdk) {
  const crates = join(repo, "scripts/omp-native");
  const assetRoot = "omp/native";
  const wasmDir = join(output, assetRoot);
  const targetDir = resolve(process.env.CARGO_TARGET_DIR ?? join(scratch, "native-target"));
  const env = { ...process.env, CARGO_TARGET_DIR: targetDir, OMP_V19_SOURCE: source, OMP_UPSTREAM_VERSION: version,
    RUSTUP_TOOLCHAIN: rustToolchain, WASI_SDK_PATH: wasiSdk, CC_wasm32_wasip1: join(wasiSdk, "bin/clang"),
    AR_wasm32_wasip1: join(wasiSdk, "bin/llvm-ar"),
    CFLAGS_wasm32_wasip1: `--sysroot=${join(wasiSdk, "share/wasi-sysroot")}` };
  const build = target => ["cargo", "build", "--locked", "--release", "--target", target];
  const unknown = "wasm32-unknown-unknown";
  const wasi = "wasm32-wasip1";
  const bindings = [
    ["", unknown, "omp_browser_terminal", "terminal"],
    ["tokenizer", unknown, "omp_browser_tokenizer", "tokenizer"],
    ["edit", wasi, "omp_browser_edit", "edit"],
    ["highlight", wasi, "omp_browser_highlight", "highlight"],
    ["shell", unknown, "omp_shell_approval", "shell-approval"],
  ];
  await mkdir(wasmDir, { recursive: true });
  const files = [];
  for (const [crate, target, library, asset] of bindings) {
    const cwd = join(crates, crate);
    await run(crate === "edit" ? ["bash", join(cwd, "build.sh"), targetDir] : build(target), cwd, env);
    const file = `${asset}.wasm`;
    await cp(join(targetDir, target, "release", `${library}.wasm`), join(wasmDir, file));
    files.push(`${assetRoot}/${file}`);
  }
  const notices = [
    ["packages/natives/THIRD-PARTY-NOTICES.txt", "THIRD-PARTY-NOTICES.txt"],
    ...["LICENSE.ctok", "gemma3-NOTICE.txt", "gemma3-TERMS.txt", "gemini4-NOTICE.txt"]
      .map(name => [`crates/natives/data/${name}`, name]),
  ];
  for (const [upstream, name] of notices) {
    await cp(join(source, upstream), join(wasmDir, name));
    files.push(`${assetRoot}/${name}`);
  }
  return files;
}

async function compile(source, output, scratch, wasiSdk) {
  const fromUpstream = name => import(pathToFileURL(join(source, "packages/coding-agent/scripts", `${name}.ts`)).href);
  const [{ embeddedRelayExtensionFiles }, { buildDocsIndexPayload }, { createJsonParsePlugin }, { createLegacyPiVirtualModulePlugin }] =
    await Promise.all(["embed-relay-extension", "generate-docs-index", "json-parse-plugin", "legacy-pi-virtual-module"].map(fromUpstream));
  const packageSource = join(source, "packages/coding-agent");
  const docs = (await buildDocsIndexPayload()).payload;
  const bundle = await Bun.build({
    entrypoints: [join(packageSource, "src/cli.ts")],
    target: "bun",
    format: "esm",
    outdir: join(output, "dist"),
    external: ["@huggingface/transformers", "fastembed", "onnxruntime-node"],
    plugins: [createJsonParsePlugin(), await createLegacyPiVirtualModulePlugin(), browserPlatformPlugin(source, repo)],
    files: await embeddedRelayExtensionFiles(),
    define: {
      "process.env.PI_BUNDLED": '"true"',
      "process.env.PI_DOCS_EMBED": JSON.stringify(docs),
    },
    // Match the upstream npm distribution's single entry: the legacy extension
    // registry generates several thousand chunks when code splitting is on.
    minify: { whitespace: true, syntax: true, identifiers: true, keepNames: true },
  });
  if (!bundle.success) throw new AggregateError(bundle.logs, "OMP CLI bundle failed");
  const files = bundle.outputs.map(file => relative(output, file.path));
  if (!files.includes(entry)) throw new Error(`OMP CLI bundle did not emit ${entry}`);
  files.push(...await compileNative(source, output, scratch, wasiSdk));
  const release = {
    "package.json": JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version, type: "module", license: "MIT", bin: { omp: entry } }, null, 2),
    "upstream.json": JSON.stringify({ version, commit, sourceURL, sha256, bunVersion, rustToolchain, wasiSdkVersion }, null, 2),
    "dist/docs-index.generated.txt": docs,
  };
  for (const [name, body] of Object.entries(release)) {
    await writeFile(join(output, name), body);
    files.push(name);
  }
  for (const license of ["LICENSE", "THIRD-PARTY-NOTICES.txt"]) {
    await cp(join(packageSource, license), join(output, license));
    files.push(license);
  }
  await writeFile(join(output, "manifest.json"), `${JSON.stringify({ entry, files: files.sort() }, null, 2)}\n`);
}

async function main() {
  if (typeof Bun === "undefined" || Bun.version !== bunVersion) throw new Error(`Build OMP CLI with Bun ${bunVersion}`);
  if (process.argv.length > 3) throw new Error("Usage: bun scripts/omp-cli/build.mjs [output-directory]");
  const wasiSdk = resolve(process.env.WASI_SDK_PATH ?? "");
  const sdkMarker = join(wasiSdk, "VERSION");
  if (!process.env.WASI_SDK_PATH || !await Bun.file(sdkMarker).exists() ||
      (await readFile(sdkMarker, "utf8")).split("\n", 1)[0].trim() !== wasiSdkVersion) {
    throw new Error(`Set WASI_SDK_PATH to a WASI SDK ${wasiSdkVersion} installation`);
  }
  const output = resolve(process.argv[2] ?? join(repo, "public/runbun/omp-cli"));
  const scratch = await mkdtemp(join(tmpdir(), "omp-cli-source-"));
  const parent = dirname(output);
  try {
    const source = await extractSource(scratch);
    await validateBrowserTransforms(source);
    await run([process.execPath, "install", "--frozen-lockfile", "--ignore-scripts", "--omit=optional"], source);
    await run([process.execPath, "run", "gen:stats"], source);
    await run([process.execPath, "run", "gen:export-viewer"], source);
    await mkdir(parent, { recursive: true });
    const hadPrevious = await isExistingRelease(output);
    const staging = await mkdtemp(join(parent, `.${basename(output)}-`));
    try {
      const next = join(staging, "next");
      const previous = join(staging, "previous");
      await mkdir(next);
      await compile(source, next, scratch, wasiSdk);
      if (hadPrevious) await rename(output, previous);
      try {
        await rename(next, output);
      } catch (error) {
        if (hadPrevious) await rename(previous, output);
        throw error;
      }
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    console.log(`OMP ${version} CLI assembled at ${output}`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

await main();
