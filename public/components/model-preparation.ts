interface Selection {
  readonly model: string;
  readonly runtime: string;
  readonly source: string;
}

interface Phase {
  readonly label: string;
  readonly started: number;
  ended?: number;
}

interface Measurement {
  value: number;
  readonly unit: string;
  total: number | undefined;
}

interface Transfer {
  readonly loaded: number;
  readonly total: number;
}

type Result = 'done' | 'failed' | 'stopped';

export interface PreparationSnapshot {
  readonly selection: Selection;
  readonly startedAt: number;
  readonly elapsed: number;
  readonly phases: readonly Phase[];
  readonly file: string | undefined;
  readonly origin: string | undefined;
  readonly measures: ReadonlyMap<string, Measurement>;
  readonly transfer: Transfer | undefined;
  readonly outcome: 'running' | 'stopping' | Result;
  readonly error: string | undefined;
}

export const prepareRefreshMs = 125;

export class PreparationRun {
  private readonly selection: Selection;
  private readonly now: () => number;
  private readonly started: number;
  private readonly startedAt: number;
  private readonly phases: Phase[];
  private current: Phase;
  private file: string | undefined;
  private origin: string | undefined;
  private readonly measures = new Map<string, Measurement>();
  private transfer: Transfer | undefined;
  private outcome: PreparationSnapshot['outcome'] = 'running';
  private error: string | undefined;
  private ended: number | undefined;
  private dirty = true;
  private published = -Infinity;
  private publishedSecond = -1;

  constructor(selection: Selection, initial: string,
    now: () => number = () => performance.now(),
    wallTime: () => number = Date.now) {
    this.selection = selection;
    this.now = now;
    this.started = this.now();
    this.startedAt = wallTime();
    this.current = { label: initial, started: 0 };
    this.phases = [this.current];
  }

  phase(label: string, file?: string): void {
    if (this.outcome !== 'running') return;
    if (label !== this.current.label) {
      const elapsed = this.now() - this.started;
      this.current.ended = elapsed;
      this.current = { label, started: elapsed };
      this.phases.push(this.current);
      this.dirty = true;
    }
    if (file !== this.file) {
      this.file = file;
      this.dirty = true;
    }
  }

  from(origin: string): void {
    if (this.outcome !== 'running' || origin === this.origin) return;
    this.origin = origin;
    this.dirty = true;
  }

  measure(label: string, value: number, unit: string, total?: number): void {
    if (this.outcome !== 'running') return;
    const item = this.measures.get(label);
    if (!item) this.measures.set(label, { value, unit, total });
    else {
      if (item.value === value && item.total === total) return;
      item.value = value;
      item.total = total;
    }
    this.dirty = true;
  }

  progress(loaded: number, total?: number): void {
    if (this.outcome !== 'running') return;
    if (this.transfer?.loaded === loaded && this.transfer.total === total) {
      return;
    }
    if (!this.transfer && total === undefined) return;
    this.transfer = total === undefined ? undefined : { loaded, total };
    this.dirty = true;
  }

  stop(): void {
    if (this.outcome !== 'running') return;
    this.outcome = 'stopping';
    this.current.ended = this.now() - this.started;
    this.dirty = true;
  }

  finish(result: Result, error?: string): void {
    this.ended = this.now() - this.started;
    this.current.ended ??= this.ended;
    this.outcome = result;
    this.error = error;
    this.file = undefined;
    this.dirty = true;
  }

  // The view samples changes at a bounded rate, not once per stream block.
  // Start, Stop and the terminal result bypass the transfer update interval.
  read(immediate = false): PreparationSnapshot | undefined {
    const moment = this.now();
    const elapsed = this.ended ?? moment - this.started;
    const second = Math.floor(elapsed / 1_000);
    if (!immediate && (moment - this.published < prepareRefreshMs ||
      (!this.dirty && second === this.publishedSecond))) return;
    this.published = moment;
    this.publishedSecond = second;
    this.dirty = false;
    return {
      selection: this.selection, startedAt: this.startedAt, elapsed,
      phases: this.phases, file: this.file, origin: this.origin,
      measures: this.measures, transfer: this.transfer,
      outcome: this.outcome, error: this.error,
    };
  }
}
