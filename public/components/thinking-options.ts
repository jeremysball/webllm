export type ThinkingMode = 'default' | 'on' | 'off';

// The exact per-request chat_template_kwargs a supported entry sends for
// thinking on and off. Descriptors live on catalog entries and may only
// be added from an inspected template/backend contract at that entry's
// revision; unsupported entries carry no descriptor and serialize
// nothing, so no prompt text ever fakes a thinking mode.
export interface ThinkingSupport {
  readonly on: Readonly<Record<string, string | boolean>>;
  readonly off: Readonly<Record<string, string | boolean>>;
}

export const THINKING_OPTION_KEY = 'webllm-thinking-options';

const modes: readonly ThinkingMode[] = ['default', 'on', 'off'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null &&
    !Array.isArray(value);
}

function isKwargs(
  value: unknown,
): value is Record<string, string | boolean> {
  if (!isRecord(value)) return false;
  const entries: [string, unknown][] = Object.entries(value);
  return entries.length > 0 && entries.every(([, field]) =>
    typeof field === 'string' || typeof field === 'boolean');
}

export function thinkingSupportOf(
  entry: unknown,
): ThinkingSupport | undefined {
  if (!isRecord(entry) || !('thinking' in entry)) return undefined;
  const support = entry.thinking;
  if (!isRecord(support) || !('on' in support) || !('off' in support)) {
    return undefined;
  }
  const { on, off } = support;
  return isKwargs(on) && isKwargs(off) ? { on, off } : undefined;
}

export function thinkingSupported(entry: unknown): boolean {
  return thinkingSupportOf(entry) !== undefined;
}

export function thinkingModesFor(
  entry: unknown,
): readonly ThinkingMode[] {
  return thinkingSupportOf(entry) ? modes : ['default'];
}

export function thinkingChatTemplateKwargs(
  entry: unknown, mode: ThinkingMode,
): Record<string, string | boolean> | undefined {
  if (!modes.includes(mode)) {
    throw new Error('Invalid thinking mode.');
  }
  if (mode === 'default') return undefined;
  const support = thinkingSupportOf(entry);
  if (!support) return undefined;
  return { ...support[mode] };
}

export function thinkingConfigKey(
  model: string, backend: string,
): string {
  if (!model || !backend ||
    model.includes('|') || backend.includes('|')) {
    throw new Error('Invalid thinking config key.');
  }
  return `${model}|${backend}`;
}

export type ThinkingOptionsMap =
  Readonly<Record<string, ThinkingMode>>;

export function savedThinkingOptions(
  saved: unknown,
): Record<string, ThinkingMode> {
  if (!isRecord(saved)) return {};
  const result: Record<string, ThinkingMode> = {};
  const entries: [string, unknown][] = Object.entries(saved);
  for (const [key, value] of entries) {
    const parts = key.split('|');
    if (parts.length !== 2 || !parts[0] || !parts[1]) continue;
    if (value === 'on' || value === 'off') result[key] = value;
  }
  return result;
}

export function thinkingModeFor(
  saved: unknown, model: string, backend: string,
): ThinkingMode {
  if (!isRecord(saved)) return 'default';
  let key: string;
  try {
    key = thinkingConfigKey(model, backend);
  } catch { return 'default'; }
  const entries: [string, unknown][] = Object.entries(saved);
  for (const [candidate, value] of entries) {
    if (candidate === key) {
      return value === 'on' || value === 'off' ? value : 'default';
    }
  }
  return 'default';
}

export function withThinkingMode(
  saved: ThinkingOptionsMap, model: string, backend: string,
  mode: ThinkingMode,
): Record<string, ThinkingMode> {
  if (!modes.includes(mode)) {
    throw new Error('Invalid thinking mode.');
  }
  const key = thinkingConfigKey(model, backend);
  const cleaned = savedThinkingOptions(saved);
  const result: Record<string, ThinkingMode> = {};
  for (const [candidate, value] of Object.entries(cleaned)) {
    if (candidate !== key) result[candidate] = value;
  }
  if (mode !== 'default') result[key] = mode;
  return result;
}
