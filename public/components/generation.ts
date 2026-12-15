interface PromptProgress {
  total: number;
  processed?: number;
  cache?: number;
}

type LayerCost = {layerRuns: number; layersMs: number; headMs: number} |
  {layerRuns?: undefined};

type Run = LayerCost & {
  stage: string;
  ms: number;
  capacity?: number | null;
  setup?: boolean;
  calls?: number;
  devices?: string[];
  deviceCacheBytes?: number;
  cacheDevices?: string[];
  cacheReads?: number;
  hostCacheBytes?: number;
  steady?: {medianMs: number; samples: number} | undefined;
};

interface GenerationUpdate {
  prompt?: PromptProgress | undefined;
  tokens?: number | undefined;
  timing?: NativeTiming | undefined;
  run?: Run | undefined;
  phase?: string | undefined;
  text?: string;
  reasoning?: string;
  reasoningDelta?: string | undefined;
  stopReason?: string;
}

interface ChatOptions {
  messages: {role: 'user' | 'assistant'; content: string}[];
  abortSignal?: AbortSignal;
  max_tokens?: number;
  seed?: number;
  temp?: number;
  temperature?: number;
  top_p?: number;
  chat_template_kwargs?: Record<string, string | boolean>;
}

interface NativeTiming {
  predicted_n: number;
  predicted_ms?: number;
  predicted_per_second?: number;
  prompt_n?: number;
  prompt_ms?: number;
  cache_n?: number;
}

interface Chunk {
  choices?: {
    delta?: {content?: string | null; reasoning_content?: unknown};
    finish_reason?: string | null;
  }[];
  prompt_progress?: PromptProgress;
  timings?: NativeTiming;
  usage?: {completion_tokens: number} | null;
  run?: Run;
  phase?: string;
}

interface ChatEngine {
  createChatCompletion(options: ChatOptions & {
    stream: true;
    return_progress: true;
    timings_per_token: true;
    onData(chunk: Chunk): void;
  }): unknown;
}

interface ChatResult {
  choices: [{finish_reason: string;
    message: {role: 'assistant'; content: string}}];
}

// Wllama streams answer text and optional reasoning as separate deltas.
export async function completeChat(
  engine: ChatEngine, options: ChatOptions,
  report: (data: GenerationUpdate) => void = () => {},
): Promise<ChatResult> {
  let answer = '';
  let finish: string | undefined;
  await engine.createChatCompletion({
    ...options, stream: true, return_progress: true, timings_per_token: true,
    onData(chunk) {
      const choice = chunk.choices?.[0];
      const delta = choice?.delta;
      const reasoningDelta = typeof delta?.reasoning_content === 'string'
        ? delta.reasoning_content : undefined;
      answer += delta?.content ?? '';
      finish = choice?.finish_reason ?? finish;
      const phase = delta?.content ? 'Writing answer' :
        reasoningDelta ? 'Thinking' : undefined;
      report({
        prompt: chunk.prompt_progress,
        tokens: chunk.timings?.predicted_n ?? chunk.usage?.completion_tokens,
        timing: chunk.timings,
        run: chunk.run, phase: chunk.phase ?? phase,
        text: answer, reasoningDelta,
      });
    },
  });
  options.abortSignal?.throwIfAborted();
  if (!finish) {
    throw new Error('The generation stream ended before the model finished.');
  }
  if (!answer.trim()) {
    throw new Error(finish === 'length'
      ? 'The model reached its token limit before producing an answer.'
      : 'The model finished without an answer.');
  }
  report({stopReason: finish});
  return {choices: [{finish_reason: finish,
    message: {role: 'assistant', content: answer}}]};
}

const eventKinds = {
  call: 'Tool call', result: 'Tool result', phase: 'Phase',
  stop: 'Model stop', error: 'Error',
};
type EventKind = keyof typeof eventKinds | 'reasoning';

interface Tracker {
  record(kind: EventKind, label?: string, value?: unknown): void;
  phase(value: string): void;
  update(data: GenerationUpdate): void;
  finish(value: string): void;
}

type Activity = Pick<HTMLDetailsElement, 'querySelector' | 'hidden' | 'open'> &
  Partial<Pick<HTMLDetailsElement, 'isConnected' | 'addEventListener'>>;
const activeTracking = new WeakMap<Activity, () => void>();
interface Interval {observed: number; duration: HTMLSpanElement}

const maxRows = 120;
const maxChars = 4000;

function clip(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) + '… [excerpt]' : text;
}
function excerpt(value: unknown): string {
  if (typeof value === 'string') return clip(value, maxChars);
  try { return clip(JSON.stringify(value, null, 2) || '', maxChars); }
  catch { return '[details unavailable]'; }
}
function seconds(ms: number): string { return (ms / 1000).toFixed(1) + ' s'; }
function runDetail(run: Run): string {
  const fields = [run.stage + ' ' + String(Math.round(run.ms)) + ' ms'];
  if (run.capacity) fields.push(String(run.capacity) + ' KV slots');
  if (run.setup) return fields.join(' · ');
  if (run.calls !== undefined) {
    fields.push(String(run.calls) + ' WebNN dispatch' +
      (run.calls === 1 ? '' : 'es'));
  } else fields.push('WebNN dispatch count unavailable');
  if (run.devices?.length) {
    fields.push('Reported device ' + run.devices.join(', '));
  } else if (run.calls !== undefined && run.calls > 0) {
    fields.push('Device unreported');
  }
  if (run.deviceCacheBytes !== undefined && run.deviceCacheBytes > 0) {
    fields.push((run.deviceCacheBytes / 1024 ** 2).toFixed(1) +
      ' MiB KV in WebNN tensors');
  }
  if (run.cacheDevices?.length) {
    fields.push('KV graph device ' + run.cacheDevices.join(', '));
  }
  if (run.cacheReads !== undefined) {
    fields.push(String(run.cacheReads) + ' KV-sized host reads');
  }
  if (run.layerRuns) {
    fields.push(String(run.layerRuns) + ' serial sessions ' +
      String(Math.round(run.layersMs)) + ' ms · logits head ' +
      String(Math.round(run.headMs)) + ' ms');
  }
  if (run.hostCacheBytes !== undefined && run.hostCacheBytes > 0) {
    fields.push((run.hostCacheBytes / 1024 ** 2).toFixed(1) +
      ' MiB cache in CPU memory');
  }
  return fields.join(' · ');
}

interface TrackingOptions {
  phaseInMetrics?: boolean;
  showRate?: (value: string) => void;
  showThinking?: (text: string) => void;
}

// Keep elapsed time moving during initialization, prefill and generation.
export function trackGeneration(
  label: string, metrics: HTMLElement, activity: Activity,
  {phaseInMetrics = true, showThinking, showRate}: TrackingOptions = {},
): Tracker {
  activeTracking.get(activity)?.();
  const started = performance.now();
  let phase = 'Starting';
  let prompt: PromptProgress | undefined;
  let tokens: number | undefined, rate: number | undefined;
  let firstToken: number | undefined, firstCount: number | undefined;
  let firstCountTime: number | undefined, run: Run | undefined;
  const element = activity.querySelector('ol');
  if (!element) throw new Error('Generation activity needs an ordered list.');
  const list = element;
  let reasoningText = '';
  let reasoningBody: HTMLPreElement | undefined;
  let disposed = false;
  const lifetime = new AbortController();
  list.replaceChildren();
  activity.hidden = false;
  activity.open = false;
  function stamp(
    element: HTMLElement, text: unknown, limit: number, observed: number,
  ) {
    const time = document.createElement('time');
    const raw = Math.floor((observed - started) / 1000);
    const total = Number.isFinite(raw) && raw > 0 ? raw : 0;
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    time.textContent = mins > 0
      ? `${String(mins)}:${String(secs).padStart(2, '0')}`
      : `:${String(secs).padStart(2, '0')}`;
    time.dateTime = mins > 0
      ? `PT${String(mins)}M${String(secs)}S` : `PT${String(secs)}S`;
    const spoken = mins > 0
      ? `${String(mins)} minute${mins === 1 ? '' : 's'}` +
        (secs > 0 ? ` ${String(secs)} second${secs === 1 ? '' : 's'}` : '')
      : `${String(secs)} second${secs === 1 ? '' : 's'}`;
    time.title = spoken + ' into this run';
    element.append(time, ' · ' + clip(String(text), limit));
  }
  function makeRow(text: string, observed?: number) {
    const row = document.createElement('li');
    if (text && observed !== undefined) stamp(row, text, 200, observed);
    list.append(row);
    if (list.childElementCount > maxRows) list.firstElementChild?.remove();
    return row;
  }
  function log(text: string, observed = performance.now()) {
    makeRow(text, observed);
  }
  function interval(text: string, observed: number) {
    const row = makeRow(text, observed);
    const duration = document.createElement('span');
    duration.title = 'Elapsed time observed in this browser.';
    row.append(duration);
    const item = {observed, duration};
    paintDuration(item, observed, true);
    return item;
  }
  function paintDuration(
    item: Interval | undefined, observed: number, running: boolean,
  ) {
    if (!item) return;
    const duration = ((observed - item.observed) / 1000).toFixed(2);
    item.duration.textContent = ' · ' + duration + 's' +
      (running ? ' running' : '');
  }
  const requestInterval = interval(label, started);
  let phaseInterval: Interval | undefined;
  function changePhase(value: string, observed = performance.now()) {
    if (disposed || value === phase) return;
    paintDuration(phaseInterval, observed, false);
    phase = value;
    phaseInterval = interval(value, observed);
  }
  function bodyFor(label: string) {
    const row = makeRow('');
    const details = document.createElement('details');
    details.className = 'generation-detail';
    const summary = document.createElement('summary');
    stamp(summary, label, 160, performance.now());
    const body = document.createElement('pre');
    details.append(summary, body);
    row.append(details);
    return body;
  }
  function record(kind: EventKind, label?: string, value?: unknown) {
    if (disposed) return;
    if (kind === 'reasoning') {
      if (typeof value === 'string') showReasoning(value, false);
      return;
    }
    if (!Object.hasOwn(eventKinds, kind)) return;
    const title = eventKinds[kind] +
      (typeof label === 'string' && label ? ' · ' + label : '');
    if (value === undefined) log(title);
    else bodyFor(title).textContent = excerpt(value);
  }
  function showReasoning(text: string, delta: boolean) {
    if (!text) return;
    const combined = delta ? reasoningText + text : text;
    const first = !reasoningText;
    reasoningText = clip(combined, maxChars);
    if (showThinking) {
      if (first) showThinking(reasoningText);
    } else reasoningBody ??= bodyFor('Thinking · local model');
  }
  function paintReasoning() {
    if (showThinking && reasoningText) showThinking(reasoningText);
    if (reasoningBody && reasoningBody.textContent !== reasoningText) {
      reasoningBody.textContent = reasoningText;
    }
  }
  function clearReasoning() {
    paintReasoning();
    reasoningBody = undefined;
    reasoningText = '';
  }
  function render() {
    const fields = [label, seconds(performance.now() - started) + ' elapsed'];
    if (phaseInMetrics) fields.push(phase);
    if (prompt && prompt.total > 0) {
      const count = (prompt.cache || 0) + (prompt.processed || 0);
      fields.push('Prompt ' + String(Math.min(prompt.total, count)) + '/' +
        String(prompt.total));
    }
    if (tokens !== undefined) fields.push(String(tokens) + ' tokens generated');
    if (rate !== undefined && Number.isFinite(rate) && rate > 0) {
      const speed = rate.toFixed(1) + ' tok/s';
      fields.push(speed);
      showRate?.(speed);
    } else showRate?.('');
    if (firstToken !== undefined) {
      fields.push('First token ' + seconds(firstToken));
    }
    if (run) fields.push(runDetail(run));
    if (run?.steady) {
      fields.push('WebNN decode median ' +
        String(Math.round(run.steady.medianMs)) + ' ms · ' +
        String(run.steady.samples) + ' tokens');
    }
    metrics.textContent = fields.join(' · ');
  }
  const timer = setInterval(() => {
    if (activity.isConnected === false) stopTracking();
    if (disposed) return;
    if (activity.open) {
      const observed = performance.now();
      paintDuration(requestInterval, observed, true);
      paintDuration(phaseInterval, observed, true);
    }
    paintReasoning();
    render();
  }, 200);
  function stopTracking() {
    if (disposed) return;
    disposed = true;
    clearInterval(timer);
    lifetime.abort();
    activeTracking.delete(activity);
  }
  activeTracking.set(activity, stopTracking);
  activity.addEventListener?.('toggle', () => {
    if (disposed || !activity.open) return;
    const observed = performance.now();
    paintDuration(requestInterval, observed, true);
    paintDuration(phaseInterval, observed, true);
  }, {signal: lifetime.signal});
  render();
  return {
    record,
    phase(value) {
      if (disposed) return;
      changePhase(value);
      render();
    },
    update(data) {
      if (disposed) return;
      const count = data.tokens;
      if (firstToken === undefined && (
        (count !== undefined && Number.isFinite(count) && count > 0) ||
        (typeof data.text === 'string' && data.text.length > 0) ||
        (typeof data.reasoningDelta === 'string' &&
          data.reasoningDelta.length > 0)
      )) {
        const observed = performance.now();
        firstToken = observed - started;
        log('First token observed', observed);
      }
      if (typeof data.reasoning === 'string') {
        showReasoning(data.reasoning, false);
      } else if (typeof data.reasoningDelta === 'string') {
        showReasoning(data.reasoningDelta, true);
      }
      if (typeof data.stopReason === 'string') record('stop', data.stopReason);
      if (data.prompt) prompt = data.prompt;
      if (data.run) {
        if (data.run.stage !== run?.stage) log(runDetail(data.run));
        run = data.run;
      }
      // Measure delivered tokens using the same wall clock for every backend.
      // Exclude loading, prompt processing and repeated final counts.
      if (count !== undefined && Number.isFinite(count) && count !== tokens) {
        tokens = count;
        if (tokens > 0) {
          const now = performance.now();
          firstCount ??= tokens;
          firstCountTime ??= now;
          if (now > firstCountTime && tokens > firstCount) {
            rate = 1000 * (tokens - firstCount) / (now - firstCountTime);
          }
        }
      }
      if (data.phase) changePhase(data.phase);
      render();
    },
    finish(value) {
      if (disposed) return;
      stopTracking();
      const observed = performance.now();
      paintDuration(requestInterval, observed, false);
      if (phaseInterval && phase === value) {
        // The caller already logged the final status, not a new operation.
        phaseInterval.duration.textContent = '';
      } else paintDuration(phaseInterval, observed, false);
      clearReasoning();
      if (run?.steady) {
        log('WebNN decode median ' + String(Math.round(run.steady.medianMs)) +
          ' ms across ' + String(run.steady.samples) + ' tokens', observed);
      }
      if (phase !== value) log(value, observed);
      phase = value;
      render();
    },
  };
}
