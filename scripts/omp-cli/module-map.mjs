import { join } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../../", import.meta.url));
const packageName = "@oh-my-pi/pi-natives";
export const browserCapabilityModule = "#omp-browser-native-capability";
// Preserve stock wrappers except where the browser needs a different host
// capability. The upstream path also defines Gate A's export contract.
const modules = new Map([
  [packageName, "packages/natives/native/index.js"],
  [`${packageName}/clipboard`, "packages/natives/native/clipboard.js"],
  [`${packageName}/desktop`, "packages/natives/native/desktop.js", "public/components/omp-native/desktop.ts"],
  [`${packageName}/file-poll`, "packages/natives/native/file-poll.js", "public/components/omp-native/file-poll.ts"],
  [`${packageName}/path`, "packages/natives/native/path.js"],
  [`${packageName}/sqlite-locks`, "packages/natives/native/sqlite-locks.js"],
  [`${packageName}/vcs`, "packages/natives/native/vcs.js"],
  [`${packageName}/THIRD-PARTY-NOTICES.txt`, "packages/natives/THIRD-PARTY-NOTICES.txt"],
  [browserCapabilityModule, undefined, "public/components/omp-native/native-capability.ts"],
].map(([specifier, upstream, browser]) => [specifier, { upstream, browser }]));

export const nativeModuleMap = Object.freeze(Object.fromEntries(
  Array.from(modules).filter(([, module]) => module.upstream).map(([specifier, { upstream }]) => [specifier, upstream]),
));
export const browserNativeOverrides = Object.freeze(Object.fromEntries(
  Array.from(modules).filter(([, module]) => module.upstream && module.browser)
    .map(([specifier, { browser }]) => [specifier, browser]),
));
export const nativeLoaderState = Object.freeze({
  importSpecifier: "./loader-state.js",
  path: "public/components/omp-native/loader-state.ts",
});

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const packageImports = new RegExp(`^${escape(packageName)}(?:/|$)|^${escape(browserCapabilityModule)}$`);
const loaderImport = new RegExp(`^${escape(nativeLoaderState.importSpecifier)}$`);

export function installModuleMap(build, sourceRoot, projectRoot = project) {
  const wrappers = new Set(Array.from(modules.values())
    .filter(({ upstream, browser }) => upstream?.endsWith(".js") && !browser)
    .map(({ upstream }) => join(sourceRoot, upstream)));
  build.onResolve({ filter: packageImports }, ({ path }) => {
    const module = modules.get(path);
    if (!module) throw new Error(`No browser-native module mapping for ${path}`);
    return { path: module.browser ? join(projectRoot, module.browser) : join(sourceRoot, module.upstream) };
  });
  build.onResolve({ filter: loaderImport }, ({ importer }) => {
    if (wrappers.has(importer)) return { path: join(projectRoot, nativeLoaderState.path) };
  });
}
