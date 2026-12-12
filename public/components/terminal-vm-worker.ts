import {createTerminalOutput} from './terminal-output.js';

// The installed libv86 module is imported by the worker's bootstrap. Only
// its serial channels and the reserved executable region cross this boundary.
interface Machine {
  run(): Promise<void>;
  add_listener(name: string, listener: (byte: number) => void): void;
  serial_send_bytes(port: number, data: Uint8Array): void;
  write_memory(data: Uint8Array, address: number): void;
}

declare const V86: new (options: {
  wasm_fn(imports: WebAssembly.Imports): Promise<WebAssembly.Exports>;
  bios: {url: string};
  vga_bios: {url: string};
  bzimage: {url: string};
  initrd: {url: string};
  memory_size: number;
  cmdline: string;
  disable_network: true;
  disable_keyboard: true;
  disable_mouse: true;
  disable_speaker: true;
  uart1: true;
  uart2: true;
}) => Machine;

interface Start {
  wasmModule: WebAssembly.Module;
  bios: string;
  vgaBios: string;
  kernel: string;
  initrd: string;
  omp: Blob;
}

function fail(): void {
  postMessage({type: 'error'});
}

async function loadExecutable(vm: Machine, omp: Blob): Promise<void> {
  // The kernel excludes this range from its allocator. The FUSE helper
  // waits for the commit byte immediately after the file before serving it.
  const base = 1024 * 1024 ** 2;
  const chunk = 4 * 1024 ** 2;
  for (let offset = 0; offset < omp.size; offset += chunk) {
    const data = await omp.slice(offset, offset + chunk).arrayBuffer();
    vm.write_memory(new Uint8Array(data), base + offset);
  }
  vm.write_memory(Uint8Array.of(1), base + omp.size);
}

function start(options: Start): Machine {
  const vm = new V86({
    wasm_fn: async imports =>
      (await WebAssembly.instantiate(options.wasmModule, imports)).exports,
    bios: {url: options.bios}, vga_bios: {url: options.vgaBios},
    bzimage: {url: options.kernel}, initrd: {url: options.initrd},
    memory_size: 1536 * 1024 ** 2,
    cmdline: 'console=ttyS0,115200 rdinit=/omp-init rootfstype=ramfs ' +
      'nokaslr random.trust_cpu=on tsc=reliable noapic memmap=308M$1024M',
    disable_network: true, disable_keyboard: true, disable_mouse: true,
    disable_speaker: true, uart1: true, uart2: true,
  });
  vm.add_listener('emulator-loaded', () => { void vm.run().catch(fail); });
  vm.add_listener('download-error', fail);
  let loading = false;
  let diagnostics = '';
  let bootLine = '';
  let bootSent = 0;
  vm.add_listener('serial0-output-byte', byte => {
    diagnostics = (diagnostics + String.fromCharCode(byte)).slice(-16);
    if (bootSent < 256 * 1024) {
      bootLine += String.fromCharCode(byte);
      if (byte === 10 || bootLine.length >= 4096) {
        postMessage({type: 'boot', text: bootLine});
        bootSent += bootLine.length;
        bootLine = '';
      }
    }
    if (!loading && diagnostics.endsWith('OMP_LOAD')) {
      loading = true;
      void loadExecutable(vm, options.omp).catch(fail);
    }
    if (/Kernel panic|OMP_FAIL/.test(diagnostics)) fail();
  });
  const frame = new Uint8Array(65536);
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let used = 0;
  vm.add_listener('serial1-output-byte', byte => {
    if (byte === 10) {
      const wire = decoder.decode(frame.subarray(0, used));
      used = 0;
      postMessage({type: 'model', wire});
    } else if (used === frame.length) {
      fail();
    } else {
      frame[used++] = byte;
    }
  });
  const output = createTerminalOutput(text => {
    postMessage({type: 'output', text});
  });
  vm.add_listener('serial2-output-byte', byte => { output.push(byte); });
  return vm;
}

let machine: Machine | undefined;
addEventListener('unhandledrejection', fail);
addEventListener('message', ({data}: MessageEvent<unknown>) => {
  if (!data || typeof data !== 'object') {
    fail();
    return;
  }
  if (machine && 'port' in data && (data.port === 1 || data.port === 2) &&
      'bytes' in data && data.bytes instanceof Uint8Array) {
    machine.serial_send_bytes(data.port, data.bytes);
  } else if (!machine && 'wasmModule' in data &&
      data.wasmModule instanceof WebAssembly.Module &&
      'omp' in data && data.omp instanceof Blob &&
      'bios' in data && typeof data.bios === 'string' &&
      'vgaBios' in data && typeof data.vgaBios === 'string' &&
      'kernel' in data && typeof data.kernel === 'string' &&
      'initrd' in data && typeof data.initrd === 'string') {
    machine = start({wasmModule: data.wasmModule, omp: data.omp,
      bios: data.bios, vgaBios: data.vgaBios, kernel: data.kernel,
      initrd: data.initrd});
  } else fail();
});
