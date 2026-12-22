import { PreparationRun, prepareRefreshMs } from './model-preparation.js';
import type { PreparationSnapshot } from './model-preparation.js';
import { readableFailure } from './runtime-diagnostics.js';
import { GGUFCatalogSizeMismatch } from './prepare-gguf.js';

export type PreparationIntent = PreparationSnapshot['selection'] & {
  readonly initial: string;
} & (
  {
    readonly surface: 'settings' | 'chat';
    prepare(run: PreparationRun, signal: AbortSignal): Promise<void>;
  } |
  {
    readonly surface: 'terminal';
    prepare(run: PreparationRun, signal: AbortSignal): Promise<Attachment>;
  }
);

interface Attachment {
  install(): void;
  discard(): Promise<void>;
}

interface Dependencies {
  acquire(surface: PreparationIntent['surface']): AbortController | undefined;
  release(owner: AbortController): void;
  select(): PreparationIntent;
  before(signal: AbortSignal): Promise<void>;
  setBusy(busy: boolean): void;
  after(intent: PreparationIntent, ready: boolean): void;
  transfer?(progress: PreparationSnapshot['transfer']): void;
}

interface Timer {
  setInterval(pulse: () => void, ms: number): number;
  clearInterval(id: number): void;
}

interface PrepareControls {
  start(intent: PreparationIntent): Promise<void>;
  cancel(): void;
  clear(surface?: 'terminal'): void;
  setBusy(busy: boolean, terminalOpen: boolean): void;
}

function required<T>(node: T | null | undefined): T {
  if (node == null) throw new Error('Incomplete model preparation view');
  return node;
}

export function bindModelPreparation(doc: Document, deps: Dependencies,
  timer: Timer = window): PrepareControls {
  function control<K extends keyof HTMLElementTagNameMap>(tag: K, id: string) {
    return required(doc.querySelector<HTMLElementTagNameMap[K]>(
      `${tag}#${id}`));
  }
  const settingsStart = control('button', 'prepare-model');
  const terminalStart = control('button', 'terminal-prepare');
  const chatStart = control('button', 'chat-prepare-model');
  const stop = control('button', 'stop-preparing');
  const chatStop = required(doc.getElementById('stop-chat'));
  const feedback = required(doc.getElementById('prepare-feedback'));
  const status = required(doc.getElementById('prepare-status'));
  const elapsedText = required(doc.getElementById('prepare-elapsed'));
  const progress = control('progress', 'prepare-progress');
  const rail = required(progress.parentElement);
  const details = control('details', 'prepare-details');
  const body = required(details.querySelector('webllm-model-prepare-details'));
  const summary = required(details.querySelector('summary'));
  const retry = required(doc.getElementById('retry-preparation'));
  let receipt: PreparationRun | undefined;
  let last: PreparationIntent | undefined;
  let retryIntent: PreparationIntent | undefined;
  let active: { owner: AbortController; run: PreparationRun } | undefined;

  function render(run: PreparationRun, immediate = false): void {
    const view = run.read(immediate);
    if (!view) return;
    const { selection, phases, outcome, elapsed } = view;
    const phase = required(phases.at(-1)).label;
    const text = outcome === 'done'
      ? last?.surface === 'terminal' ? 'K2 Q4 is ready for OMP.'
        : `${selection.model} is cached on this device.`
      : outcome === 'failed' ? `Could not finish: ${phase}. ${view.error ?? ''}`
      : outcome === 'stopped' ? 'Stopped.'
      : outcome === 'stopping' ? 'Stopping after the current file operation…'
      : phase + '…';
    if (status.textContent !== text) status.textContent = text;
    status.toggleAttribute('data-error', outcome === 'failed');
    if (outcome !== 'done') delete status.dataset.receipt;
    else if (status.dataset.receipt !== 'done') status.dataset.receipt = 'done';
    const seconds = Math.floor(elapsed / 1_000);
    const time = seconds < 60 ? `${String(seconds)}s elapsed`
      : `${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s elapsed`;
    if (elapsedText.textContent !== time) elapsedText.textContent = time;
    const transfer = outcome === 'running' && view.transfer;
    if (transfer) {
      const previous = progress.hidden ? null : progress.value;
      const percent = Math.floor(100 * transfer.loaded / transfer.total);
      if (percent !== previous) {
        progress.value = percent;
        rail.toggleAttribute('data-flow', previous !== null &&
          percent >= previous);
        rail.style.setProperty('--transferred', String(percent / 100));
      }
    }
    progress.hidden = !transfer;
    deps.transfer?.(transfer || undefined);
    if (details.open) body.show(view);
  }

  details.addEventListener('toggle', () => {
    if (details.open && receipt) render(receipt, true);
  });

  function cancel(): void {
    if (!active || active.owner.signal.aborted) return;
    stop.disabled = true;
    active.run.stop();
    render(active.run, true);
    active.owner.abort();
  }

  async function start(intent: PreparationIntent): Promise<void> {
    if (active) return;
    const { surface, model, runtime, source, initial } = intent;
    const owner = deps.acquire(surface);
    if (!owner) return;
    const { signal } = owner;
    const run = receipt = new PreparationRun({ model, runtime, source },
      initial);
    active = { owner, run };
    last = intent;
    retryIntent = undefined;
    const home = surface === 'settings' ? 'prepare-feedback-home'
      : `${surface}-prepare-feedback`;
    feedback.dataset.preparationHome = home;
    if (!feedback.closest('dialog[open]')) {
      required(doc.getElementById(home)).append(feedback);
    }
    feedback.hidden = false;
    retry.hidden = chatStop.hidden = true;
    stop.hidden = stop.disabled = false;
    deps.setBusy(true);
    stop.focus({ preventScroll: true });
    render(run, true);
    const pulse = timer.setInterval(() => { render(run); }, prepareRefreshMs);
    let ready = false;
    try {
      await deps.before(signal);
      signal.throwIfAborted();
      if (intent.surface === 'terminal') {
        const attachment = await intent.prepare(run, signal);
        if (signal.aborted) {
          await attachment.discard();
          signal.throwIfAborted();
        }
        attachment.install();
      } else {
        await intent.prepare(run, signal);
        signal.throwIfAborted();
      }
      run.finish('done');
      ready = true;
    } catch (error) {
      if (signal.aborted) run.finish('stopped');
      else run.finish('failed', readableFailure(error));
      if (!(error instanceof GGUFCatalogSizeMismatch) || signal.aborted) {
        retryIntent = intent;
        retry.textContent = `Retry ${model} · ${runtime} · ${source}`;
        retry.hidden = false;
      }
    } finally {
      timer.clearInterval(pulse);
      render(run, true);
      active = undefined;
      deps.release(owner);
      const restoreFocus = doc.activeElement === stop;
      stop.hidden = true;
      chatStop.hidden = false;
      deps.setBusy(false);
      deps.after(intent, ready);
      if (restoreFocus) {
        const trigger = surface === 'settings' ? settingsStart
          : surface === 'terminal' ? terminalStart : chatStart;
        const inSettings = Boolean(feedback.closest('dialog[open]'));
        const target = !retry.hidden ? retry
          : (!inSettings || surface === 'settings') &&
            trigger.checkVisibility() && !trigger.disabled ? trigger : summary;
        target.focus({ preventScroll: true });
      }
    }
  }
  stop.addEventListener('click', cancel);
  settingsStart.addEventListener('click', () => { void start(deps.select()); });
  retry.addEventListener('click', () => {
    if (retryIntent) void start(retryIntent);
  });
  return {
    start, cancel,
    clear(surface): void {
      if (active || (retryIntent && surface !== 'terminal')) return;
      if ((last?.surface === 'terminal') !== (surface === 'terminal')) return;
      receipt = last = retryIntent = undefined;
      feedback.hidden = retry.hidden = true;
      details.open = false;
    },
    setBusy(busy: boolean, terminalOpen: boolean): void {
      settingsStart.disabled = chatStart.disabled = busy || terminalOpen;
      retry.toggleAttribute('disabled', busy ||
        terminalOpen && retryIntent?.surface !== 'terminal');
    },
  };
}
