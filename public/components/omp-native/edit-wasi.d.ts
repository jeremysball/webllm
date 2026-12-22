declare module "node:wasi" {
  export class WASI {
    constructor(options: {
      version: "preview1";
      preopens: Record<string, string>;
      returnOnExit: boolean;
    });
    getImportObject(): WebAssembly.Imports;
    initialize(instance: WebAssembly.Instance): void;
  }
}
