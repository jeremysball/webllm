export interface LocalModelIdentity {
  readonly id: string;
  readonly name: string;
  readonly contextTokens: number;
}

export interface LocalModelLoadOptions {
  n_ctx: number;
  jinja: true;
  default_template_kwargs?: { reasoning_effort: string };
  n_gpu_layers?: number;
}

export interface LocalModelDecision {
  modelKey: string;
  statusText: string;
  needsLoad: boolean;
  needsEviction: boolean;
}

export function localModelDecision(
  loadedModel: string | undefined, device: string, entryId: string,
): LocalModelDecision {
  const modelKey = device + '/' + entryId;
  const needsLoad = loadedModel !== modelKey;
  return {
    modelKey,
    statusText: needsLoad
      ? 'Checking model cache…'
      : 'Starting the local run…',
    needsLoad,
    needsEviction: needsLoad && Boolean(loadedModel),
  };
}

export function localModelLoadOptions(
  entry: LocalModelIdentity, device: string,
): LocalModelLoadOptions {
  const options: LocalModelLoadOptions = {
    n_ctx: entry.contextTokens,
    jinja: true,
  };
  if (entry.name.startsWith('K2 Horizon')) {
    options.default_template_kwargs = { reasoning_effort: 'low' };
  }
  if (device === 'cpu') {
    options.n_gpu_layers = 0;
  }
  return options;
}

export function webgpuAdapterError(
  device: string, hasAdapter: boolean,
): string | null {
  if (device === 'gpu' && !hasAdapter) {
    return 'No WebGPU adapter is available. Select CPU (Wasm).';
  }
  return null;
}

export function missingChatTemplateError(
  entryName: string, chatTemplate: string | null,
): string | null {
  if (chatTemplate) return null;
  return entryName + ' has no embedded chat template. ' +
    'Select another model.';
}
