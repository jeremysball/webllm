// One span is either the complete prompt or one subsequent decode token.
// Count ONNX session invocations separately from observed WebNN dispatches.
interface BlockCost {
  layerRuns: number;
  layersMs: number;
  headRuns: number;
  headMs: number;
}

interface Span<T> {
  logits: T;
  cost: BlockCost & {sessionRuns: number};
}

type Step<T> = (id: number, final: boolean, signal: AbortSignal,
  cost: BlockCost) => Promise<T | undefined>;

// This export accepts one row per layer call. A future multi-row export
// can implement the same span boundary without changing the sampling loop.
export async function runSingleRowSpan<T>(
  tokens: readonly number[], signal: AbortSignal, step: Step<T>,
  progress?: (processed: number) => void,
): Promise<Span<T>> {
  const cost = {layerRuns: 0, layersMs: 0, headRuns: 0, headMs: 0};
  let logits: T | undefined;
  for (const [index, id] of tokens.entries()) {
    signal.throwIfAborted();
    const final = index + 1 === tokens.length;
    logits = await step(id, final, signal, cost);
    if (!final) progress?.(index + 1);
  }
  if (logits === undefined) throw new Error('No logits for token span');
  const sessionRuns = cost.layerRuns + cost.headRuns;
  return {logits, cost: {...cost, sessionRuns}};
}
