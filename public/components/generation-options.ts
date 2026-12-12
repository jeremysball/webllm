export interface GenerationSettings {
  temp: number;
  top_p: number;
  max_tokens: number;
}

export const GENERATION_OPTION_KEY = 'webllm-generation-options';

export function readGenerationOptions(values: {
  temp: string;
  topP: string;
  maxTokens: string;
}): GenerationSettings {
  const temp = Number(values.temp);
  const topP = Number(values.topP);
  const maxTokens = Math.round(Number(values.maxTokens));
  return {
    temp: Number.isFinite(temp) ? Math.min(2, Math.max(0, temp)) : 0.8,
    top_p: Number.isFinite(topP) ?
      Math.min(1, Math.max(0.05, topP)) : 0.9,
    max_tokens: Number.isFinite(maxTokens) ?
      Math.min(4096, Math.max(16, maxTokens)) : 512,
  };
}

export function savedGenerationOptions(
  saved: unknown,
): Partial<GenerationSettings> {
  if (!saved || typeof saved !== 'object') return {};
  const result: Partial<GenerationSettings> = {};
  if ('temp' in saved && typeof saved.temp === 'number' &&
    Number.isFinite(saved.temp)) {
    result.temp = saved.temp;
  }
  if ('top_p' in saved && typeof saved.top_p === 'number' &&
    Number.isFinite(saved.top_p)) {
    result.top_p = saved.top_p;
  }
  if ('max_tokens' in saved && typeof saved.max_tokens === 'number' &&
    Number.isFinite(saved.max_tokens)) {
    result.max_tokens = saved.max_tokens;
  }
  return result;
}
