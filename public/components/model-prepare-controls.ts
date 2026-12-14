import { PreparationRun, prepareRefreshMs } from './model-preparation.js';
import type { PreparationSnapshot } from './model-preparation.js';

type Action = PreparationSnapshot['selection'] & {
  initial: string;
  execute: (run: PreparationRun, signal: AbortSignal) => Promise<void>;
  after: () => void;
};

interface Dependencies {
  acquire(): AbortController | undefined;
  release(owner: AbortController): void;
  select(): Action;
  setBusy(busy: boolean): void;
  transfer?(progress: PreparationSnapshot['transfer']): void;
}

interface Timer {
  setInterval(pulse: () => void, ms: number): number;
  clearInterval(id: number): void;
}

interface PrepareControls {
  clear(): void;
  setBusy(busy: boolean): void;
  observe(selection: PreparationSnapshot['selection'], initial: string): {
    run: PreparationRun;
    finish(outcome: 'done' | 'failed' | 'stopped', error?: string): void;
  };
}

function required<T>(node: T | null | undefined): T {
  if (node == null) throw new Error('Incomplete model preparation view');
  return node;
}

function failure(error: unknown): string {
  const message: unknown = error && typeof error === 'object' &&
    'message' in error ? error.message : undefined;
  return String(message || error);
}

export function bindModelPreparation(doc: Document, deps: Dependencies,
  timer: Timer = window): PrepareControls {
  function control<K extends keyof HTMLElementTagNameMap>(tag: K, id: string) {
    return required(doc.querySelector<HTMLElementTagNameMap[K]>(
      `${tag}#${id}`));
  }
  const start = control('button', 'prepare-model');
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
  const dismiss = control('button', 'dismiss-preparation');
  let receipt: PreparationRun | undefined;
  let expiry: number | undefined;

  function resetExpiry(): void {
    window.clearTimeout(expiry);
    delete feedback.dataset.expired;
    delete feedback.dataset.dismissed;
  }

  dismiss.addEventListener('click', () => {
    feedback.dataset.dismissed = '';
    dismiss.hidden = true;
    if (feedback.parentElement?.id === 'prepare-feedback-home') {
      doc.getElementById('chat-link')?.focus({preventScroll: true});
    } else {
      (retry.hidden ? summary : retry).focus({preventScroll: true});
    }
  });

  function begin(run: PreparationRun): number {
    resetExpiry();
    receipt = run;
    retry.hidden = dismiss.hidden = true;
    feedback.hidden = false;
    render(run, true);
    return timer.setInterval(() => { render(run); }, prepareRefreshMs);
  }
  function end(run: PreparationRun, pulse: number, failed: boolean): void {
    timer.clearInterval(pulse);
    render(run, true);
    dismiss.hidden = !failed;
    if (!failed) {
      expiry = window.setTimeout(() => {
        feedback.dataset.expired = '';
      }, 5000);
    }
  }

  function render(run: PreparationRun, immediate = false): void {
    const view = run.read(immediate);
    if (!view) return;
    const { selection, phases, outcome, elapsed } = view;
    const phase = required(phases.at(-1)).label;
    const text = outcome === 'done'
      ? `${selection.model} is cached on this device.`
      : outcome === 'failed' ? `Could not finish: ${phase}. ${view.error ?? ''}`
      : outcome === 'stopped' ? 'Stopped.'
      : outcome === 'stopping' ? 'Stopping after the current file operation…'
      : phase + '…';
    if (status.textContent !== text) status.textContent = text;
    status.toggleAttribute('data-error', outcome === 'failed');
    if (outcome === 'done') status.dataset.receipt = 'done';
    else delete status.dataset.receipt;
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

  async function prepare(): Promise<void> {
    const owner = deps.acquire();
    if (!owner) return;
    const { signal } = owner;
    const { model, runtime, source, initial, execute, after } = deps.select();
    const run = new PreparationRun({ model, runtime, source },
      initial);
    const cancel = () => {
      if (signal.aborted) return;
      stop.disabled = true;
      run.stop();
      render(run, true);
      owner.abort();
    };
    stop.addEventListener('click', cancel);
    const pulse = begin(run);
    chatStop.hidden = true;
    stop.hidden = stop.disabled = false;
    deps.setBusy(true);
    stop.focus({ preventScroll: true });
    try {
      await execute(run, signal);
      signal.throwIfAborted();
      run.finish('done');
    } catch (error) {
      if (signal.aborted) run.finish('stopped');
      else {
        run.finish('failed', failure(error));
        retry.hidden = false;
      }
    } finally {
      stop.removeEventListener('click', cancel);
      end(run, pulse, !retry.hidden);
      deps.release(owner);
      const restoreFocus = doc.activeElement === stop;
      stop.hidden = true;
      chatStop.hidden = false;
      deps.setBusy(false);
      after();
      if (restoreFocus) {
        const target = !retry.hidden ? retry
          : start.checkVisibility() ? start : summary;
        target.focus({ preventScroll: true });
      }
    }
  }
  const onStart = () => { void prepare(); };
  start.addEventListener('click', onStart);
  retry.addEventListener('click', onStart);
  return {
    observe(selection, initial) {
      const run = new PreparationRun(selection, initial);
      const pulse = begin(run);
      return {
        run,
        finish(outcome, error) {
          run.finish(outcome, error);
          end(run, pulse, outcome === 'failed');
        },
      };
    },
    clear(): void {
      resetExpiry();
      receipt = undefined;
      dismiss.hidden = true;
      feedback.hidden = true;
      retry.hidden = true;
    },
    setBusy(busy: boolean): void {
      start.disabled = busy;
      retry.toggleAttribute('disabled', busy);
    },
  };
}
