import { thinkingModesFor, thinkingSupported } from './thinking-options.ts';
import type { ThinkingMode, ThinkingSupport } from './thinking-options.ts';

export interface RuntimeCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly backends: readonly string[];
  readonly thinking?: ThinkingSupport;
}

const runtimeNames = {
  webnn: 'WebNN (request NPU)',
  cpu: 'GGUF CPU (Wasm)',
  gpu: 'WebGPU',
  'onnx-cpu': 'ONNX CPU (Wasm, experimental)',
};

type Backend = keyof typeof runtimeNames;
const backends: readonly Backend[] = ['webnn', 'cpu', 'gpu', 'onnx-cpu'];

export function runtimeBackendName(backend: Backend): string {
  return runtimeNames[backend];
}

export interface RuntimePreference {
  readonly model: string;
  readonly backend: string;
}

export interface RuntimeSelection extends RuntimePreference {
  readonly backend: Backend;
}

export interface RuntimeCapabilities {
  readonly webnn: boolean;
  readonly webgpu: boolean;
}

export function runtimeCapabilities(browser: unknown): RuntimeCapabilities {
  const nav = typeof browser === 'object' && browser !== null ? browser : {};
  const ml = 'ml' in nav ? nav.ml : undefined;
  const gpu = 'gpu' in nav ? nav.gpu : undefined;
  return {
    webnn: typeof ml === 'object' && ml !== null && 'createContext' in ml &&
      typeof ml.createContext === 'function',
    webgpu: typeof gpu === 'object' && gpu !== null &&
      'requestAdapter' in gpu && typeof gpu.requestAdapter === 'function',
  };
}

const k2Identity = 'k2-horizon-0.9b';
const fp16 = 'k2-onnx';
const q4 = '0.9B/1B-Q4_K_M';
const k2Precisions: Readonly<Partial<Record<string, string>>> = {
  [fp16]: 'FP16',
  'k2-onnx-int4': 'INT4',
  [q4]: 'Q4',
  '0.9B/1B-Q8_0': 'Q8',
};
const { parse: parseJson }: { parse(text: string): unknown } = JSON;

interface Choice {
  readonly id: string;
  readonly name: string;
}

interface Model extends Choice {
  readonly entries: RuntimeCatalogEntry[];
}

interface BackendChoice extends Choice {
  readonly id: Backend;
  readonly unavailable: string | null;
}

interface PickerView {
  readonly models: readonly Choice[];
  readonly model: string | null;
  readonly backends: readonly BackendChoice[];
  readonly precisions: readonly Choice[];
  readonly selection: RuntimeSelection | null;
  readonly thinkingModes: readonly ThinkingMode[];
  readonly thinkingSupported: boolean;
}

type Control = 'model' | 'backend' | 'precision';

function groupModels(catalog: readonly RuntimeCatalogEntry[]): Model[] {
  const groups = new Map<string, Model>();
  for (const entry of catalog) {
    if (!backends.some(id => entry.backends.includes(id))) continue;
    const isK2 = Object.hasOwn(k2Precisions, entry.id);
    const id = isK2 ? k2Identity : entry.id;
    let model = groups.get(id);
    if (!model) {
      const name = isK2 ? 'K2 Horizon 0.9B' : entry.name.replace(/ Q4$/u, '');
      model = { id, name, entries: [] };
      groups.set(id, model);
    }
    model.entries.push(entry);
  }
  return [...groups.values()];
}

function unavailable(
  backend: string,
  caps: RuntimeCapabilities,
): string | null {
  if (backend === 'webnn' && !caps.webnn) return 'WebNN API unavailable.';
  if (backend === 'gpu' && !caps.webgpu) return 'WebGPU API unavailable.';
  return null;
}

function isPreference(value: unknown): value is RuntimePreference {
  return typeof value === 'object' && value !== null &&
    'model' in value && typeof value.model === 'string' &&
    'backend' in value && typeof value.backend === 'string';
}

export function supportedRuntime(
  catalog: readonly RuntimeCatalogEntry[],
  value: unknown,
  caps: RuntimeCapabilities,
): RuntimeSelection | undefined {
  if (!isPreference(value)) return;
  const backend = backends.find(id => id === value.backend);
  if (!backend || unavailable(backend, caps) || !catalog.some(entry =>
    entry.id === value.model && entry.backends.includes(backend))) return;
  return { model: value.model, backend };
}

export function restoreRuntime(
  catalog: readonly RuntimeCatalogEntry[],
  saved: string | null,
  caps: RuntimeCapabilities,
): { selection: RuntimeSelection; notice: string | null } {
  const safe: RuntimeSelection = { model: q4, backend: 'cpu' };
  if (saved === null) {
    return {
      selection: caps.webnn ? { model: fp16, backend: 'webnn' } : safe,
      notice: null,
    };
  }
  let preference: unknown;
  try { preference = parseJson(saved); } catch { /* Invalid saved choice. */ }
  const selection = supportedRuntime(catalog, preference, caps);
  if (selection) return { selection, notice: null };
  const reason = isPreference(preference)
    ? unavailable(preference.backend, caps) : null;
  return {
    selection: safe,
    notice: 'Saved model choice unavailable. ' +
      (reason ? reason + ' ' : '') +
      'Using K2 Horizon 0.9B Q4 on CPU instead. ' +
      'Your saved choice is unchanged.',
  };
}

export class RuntimePickerOptions {
  private models: Model[] = [];
  private preference: RuntimeSelection | undefined;
  private readonly remembered = new Map<string, Map<string, string>>();

  setCatalog(catalog: readonly RuntimeCatalogEntry[]): void {
    this.models = groupModels(catalog);
    this.rememberPreference();
  }

  setPreference(preference: RuntimeSelection | undefined): void {
    this.preference = preference;
    this.rememberPreference();
  }

  project(caps: RuntimeCapabilities): PickerView {
    const desired = this.preference;
    const model = desired && this.models.find(({ entries }) =>
      entries.some(({ id }) => id === desired.model));
    const selection = model && !unavailable(desired.backend, caps) &&
      model.entries.some(entry => entry.id === desired.model &&
        entry.backends.includes(desired.backend)) ? desired : null;
    const entries = selection && model
      ? model.entries.filter(({ backends }) =>
        backends.includes(selection.backend))
      : [];
    const entry = selection ? model?.entries.find(candidate =>
      candidate.id === selection.model) : undefined;
    const supported = entry !== undefined && thinkingSupported(entry);
    return {
      models: this.models,
      model: model?.id ?? null,
      backends: model ? backends.flatMap(id =>
        model.entries.some(entry => entry.backends.includes(id))
          ? [{ id, name: runtimeBackendName(id),
            unavailable: unavailable(id, caps) }] : []) : [],
      precisions: entries.length > 1 ? entries.map(({ id, name }) =>
        ({ id, name: k2Precisions[id] ?? name })) : [],
      selection,
      thinkingModes: thinkingModesFor(entry),
      thinkingSupported: supported,
    };
  }

  select(
    control: Control,
    value: string,
    caps: RuntimeCapabilities,
  ): RuntimeSelection | undefined {
    const current = this.project(caps);
    const model = this.models.find(({ id }) => id === current.model);
    let next: RuntimeSelection | undefined;
    switch (control) {
      case 'model': {
        if (value === current.model) return;
        const target = this.models.find(({ id }) => id === value);
        if (!target) return;
        next = this.choose(target, current.selection?.backend, caps);
        break;
      }
      case 'backend':
        if (!current.backends.some(({ id, unavailable }) =>
          id === value && unavailable === null)) return;
        next = model && this.choose(model, value, caps);
        break;
      case 'precision': {
        const backend = current.selection?.backend;
        if (!backend || !current.precisions.some(({ id }) => id === value)) {
          return;
        }
        next = { model: value, backend };
        break;
      }
    }
    if (!next || (next.model === current.selection?.model &&
      next.backend === current.selection.backend)) return;
    return next;
  }

  private rememberPreference(): void {
    const preference = this.preference;
    if (!preference) return;
    const { model: entryId, backend } = preference;
    const model = this.models.find(({ entries }) => entries.some(entry =>
      entry.id === entryId && entry.backends.includes(backend)));
    if (!model) return;
    let devices = this.remembered.get(model.id);
    if (!devices) {
      devices = new Map<string, string>();
      this.remembered.set(model.id, devices);
    }
    devices.set(backend, entryId);
  }

  private choose(
    model: Model,
    preferred: string | undefined,
    caps: RuntimeCapabilities,
  ): RuntimeSelection | undefined {
    const available = backends.filter(id => !unavailable(id, caps) &&
      model.entries.some(entry => entry.backends.includes(id)));
    const backend = available.find(id => id === preferred) ?? available[0];
    if (!backend) return;
    const remembered = this.remembered.get(model.id)?.get(backend);
    const entry = model.entries.find(({ id, backends }) =>
      id === remembered && backends.includes(backend)) ??
      model.entries.find(({ backends }) => backends.includes(backend));
    if (entry) return { model: entry.id, backend };
  }
}
