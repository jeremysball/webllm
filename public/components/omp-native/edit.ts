import {
  array, editCall, expect, invalidResult, isRecord, nullable, number, string,
} from "./edit-runtime.ts";
import { hashlineFileHash } from "./edit-projection.ts";
import {
  isOutcome, isPreview, isWrite, strings,
  type EditApplyOutcome, type EditApplyRequest, type EditPolicy,
  type EditPreviewBatch, type EditUrlResolution, type EditWriteRequest,
  type EditWriteResponse,
} from "./edit-types.ts";

export * from "./edit-projection.ts";
export type * from "./edit-types.ts";

const storeId = Symbol("OMP EditStore handle");
const stores = new FinalizationRegistry<number>((id) => {
  editCall({ op: "dropStore", id });
});
const sessions = new FinalizationRegistry<number>((id) => {
  editCall({ op: "dropSession", id });
});
const optionalText = nullable(string);
const optionalLines = nullable(array(number));
const previewPass = nullable(isPreview);

export class EditStore {
  #id: number | undefined = expect(editCall({ op: "store" }), number);

  constructor() {
    stores.register(this, this[storeId](), this);
  }

  [storeId](): number { return this.#id ?? 0; }

  recordSnapshot(path: string, text: string, lines?: number[] | null): string {
    const id = this.#id;
    return id === undefined
      ? hashlineFileHash(text)
      : expect(editCall({ op: "record", id, path, text, lines }), string);
  }

  recordSnapshotFile(path: string, lines?: number[] | null): string | null {
    return expect(this.#call({ op: "recordFile", path, lines }), optionalText);
  }

  recordSeenLines(path: string, tag: string, lines: number[]): void {
    this.#call({ op: "recordSeen", path, tag, lines });
  }

  recordSeenLinesFromBody(path: string, tag: string, body: string): void {
    this.#call({ op: "recordBody", path, tag, body });
  }

  headText(path: string): string | null {
    return expect(this.#call({ op: "headText", path }), optionalText);
  }

  headHash(path: string): string | null {
    return expect(this.#call({ op: "headHash", path }), optionalText);
  }

  byHashText(path: string, hash: string): string | null {
    return expect(this.#call({ op: "byHash", path, hash }), optionalText);
  }

  seenLines(path: string, hash: string): number[] | null {
    return expect(this.#call({ op: "seen", path, hash }), optionalLines);
  }

  invalidate(path: string): void { this.#call({ op: "invalidate", path }); }
  relocate(from: string, to: string): void {
    this.#call({ op: "relocate", from, to });
  }
  clear(): void { this.#call({ op: "clear" }); }

  close(): void {
    const id = this.#id;
    if (id === undefined) return;
    this.#id = undefined;
    stores.unregister(this);
    editCall({ op: "closeStore", id });
  }

  #call(command: object): unknown {
    return this.#id === undefined
      ? null : editCall({ ...command, id: this.#id });
  }
}

type Preview = (error: Error | null, batch: EditPreviewBatch) => void;
type Resolver = (error: Error | null, url: string) =>
  Promise<EditUrlResolution>;
type Writer = (error: Error | null, request: EditWriteRequest) =>
  Promise<EditWriteResponse>;

type Phase = "open" | "applying" | "closed";

export class EditSession {
  readonly #id: number;
  #phase: Phase = "open";
  #preview: Preview | null | undefined;
  #resolver: Resolver | null | undefined;
  #scheduled = false;
  #pending = false;

  constructor(
    store: EditStore,
    policy: EditPolicy,
    onPreview?: Preview | null,
    resolveUrl?: Resolver | null,
  ) {
    this.#id = expect(editCall({
      op: "session", store: store[storeId](), policy,
    }), number);
    this.#preview = onPreview;
    this.#resolver = resolveUrl;
    sessions.register(this, this.#id, this);
  }

  push(delta: string): void { this.#update({ op: "push", delta }); }
  setArgsJson(args: string): void { this.#update({ op: "setArgs", args }); }
  finish(): void { this.#update({ op: "finish" }); }

  close(): void {
    if (this.#phase === "open") this.#dispose();
  }

  async apply(
    request: EditApplyRequest, writer: Writer,
  ): Promise<EditApplyOutcome> {
    if (this.#phase !== "open") {
      throw new Error("Edit session is closed");
    }
    this.#phase = "applying";
    this.#preview = undefined;
    const resolver = this.#resolver;
    const seen = new Set<string>();
    const apply = { op: "apply", ...request };
    try {
      if (resolver) {
        const urls = expect(this.#call({ op: "applyUrls" }), strings);
        await this.#resolve(resolver, urls, seen, "applying");
      }
      let step = this.#call(apply);
      for (;;) {
        if (!isRecord(step)) throw invalidResult();
        if (step.write !== undefined) {
          const write = expect(step.write, isWrite);
          step = this.#call(await writeReply(writer, write));
        } else if (step.outcome !== undefined) {
          return expect(step.outcome, isOutcome);
        } else {
          const urls = expect(step.urls, strings);
          if (!resolver ||
            !await this.#resolve(resolver, urls, seen, "applying")) {
            return expect(step.unresolved, isOutcome);
          }
          step = this.#call(apply);
        }
      }
    } finally {
      this.#dispose();
    }
  }

  #call(command: object): unknown {
    return editCall({ ...command, id: this.#id });
  }

  #update(command: object): void {
    if (this.#phase !== "open") return;
    this.#call(command);
    if (!this.#preview) return;
    this.#pending = true;
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => { void this.#pump(); });
  }

  #isOpen(): boolean {
    return this.#phase === "open";
  }

  async #pump(): Promise<void> {
    const notify = this.#preview;
    try {
      if (!notify) return;
      while (this.#phase === "open" && this.#pending) {
        this.#pending = false;
        const seen = new Set<string>();
        for (;;) {
          const batch = expect(this.#call({ op: "preview" }), previewPass);
          if (!batch) break;
          const { urls, ...preview } = batch;
          const resolver = this.#resolver;
          if (resolver && urls.length) {
            const changed = await this.#resolve(resolver, urls, seen, "open");
            if (!this.#isOpen()) return;
            if (changed) continue;
          }
          if (preview.files.length || !preview.streaming) notify(null, preview);
          if (!preview.streaming) {
            this.#preview = undefined;
            return;
          }
          break;
        }
      }
    } catch {
      // A failing delivery ends the native preview pump without closing apply.
      this.#preview = undefined;
    } finally {
      this.#scheduled = false;
    }
  }

  async #resolve(
    resolver: Resolver, urls: string[], seen: Set<string>, phase: Phase,
  ): Promise<boolean> {
    let changed = false;
    for (const url of urls) {
      if (seen.has(url)) continue;
      seen.add(url);
      let answer: EditUrlResolution;
      try {
        answer = await resolver(null, url);
      } catch (error) {
        answer = { error: reason(error), planWritable: false };
      }
      if (this.#phase !== phase) return false;
      this.#call({ op: "provide", url, ...answer });
      changed = true;
    }
    return changed;
  }

  #dispose(): void {
    this.#phase = "closed";
    this.#preview = undefined;
    this.#resolver = undefined;
    this.#pending = false;
    sessions.unregister(this);
    this.#call({ op: "dropSession" });
  }
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function writeReply(writer: Writer, request: EditWriteRequest) {
  try {
    const response = await writer(null, request);
    return { op: "reply", ...response };
  } catch (error) {
    return { op: "reply", error: reason(error) };
  }
}
