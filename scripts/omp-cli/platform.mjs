import { readFile } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";
import { installModuleMap } from "./module-map.mjs";
import { adaptBrowserSource, browserTransformFiles } from "./transforms.mjs";

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function browserPlatformPlugin(sourceRoot, projectRoot) {
  const root = resolve(sourceRoot);
  const packages = resolve(root, "packages");
  const paths = browserTransformFiles.map(file => escape(resolve(packages, file)));
  return {
    name: "omp-browser-platform",
    setup(build) {
      build.onLoad({ filter: new RegExp(`^(?:${paths.join("|")})$`) }, async ({ path }) => ({
        loader: extname(path).slice(1),
        contents: adaptBrowserSource(relative(packages, path), await readFile(path, "utf8")),
      }));
      installModuleMap(build, root, projectRoot);
    },
  };
}
