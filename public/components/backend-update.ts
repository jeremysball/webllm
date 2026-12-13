import {
  runtimeBackendName,
  type RuntimeSelection,
} from './runtime-picker-options.ts';

export interface BackendCatalogEntry {
  readonly id: string;
  readonly name: string;
}

export interface BackendUpdate<Entry extends BackendCatalogEntry> {
  readonly entry: Entry;
  readonly generationDisabled: boolean;
  readonly onnxPanelHidden: boolean;
  readonly summary: string;
  readonly preference: string | undefined;
}

export function isOnnxBackend(backend: string): boolean {
  return backend === 'webnn' || backend === 'onnx-cpu';
}

export function backendUpdate<Entry extends BackendCatalogEntry>(
  catalog: readonly Entry[],
  selection: RuntimeSelection,
  changed: boolean,
): BackendUpdate<Entry> | undefined {
  const entry = catalog.find(candidate =>
    candidate.id === selection.model);
  if (entry === undefined) return undefined;
  const onnx = isOnnxBackend(selection.backend);
  return {
    entry,
    generationDisabled: onnx,
    onnxPanelHidden: !onnx,
    summary: entry.name + ' · ' + runtimeBackendName(selection.backend),
    preference: changed ? JSON.stringify({
      model: entry.id, backend: selection.backend,
    }) : undefined,
  };
}
