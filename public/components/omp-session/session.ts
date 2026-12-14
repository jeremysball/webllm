import {
  ompAgentDir, ompAgentDirKey, ompCliMount, ompHome, ompProjectCwd,
  ompProjectMount,
} from './contract.ts';
import type {
  ConnectRunBun, OmpFiles, OmpModelFetch, OmpTerminalScreen,
} from './contract.ts';
import { loadOmpCliAssets, mountOmpCliAssets } from './manifest.ts';
import { stageOmpProject } from './project.ts';
import { createOmpTerminalChannel } from './terminal.ts';

export interface OmpSessionOptions {
  directory: FileSystemDirectoryHandle;
  screen: OmpTerminalScreen;
  connect: ConnectRunBun;
  fetchModel: OmpModelFetch;
  modelsYaml: string;
  modelSelector: string;
  quick?: boolean;
  signal?: AbortSignal;
  onPhase?: (label: string) => void;
  onProgress?: (loaded: number, files: number) => void;
}

export interface OmpSession {
  done: Promise<number | null>;
  close(): Promise<void>;
}

function parentDirs(files: OmpFiles): string[] {
  const dirs = new Set([ompProjectMount]);
  for (const path of files.keys()) {
    for (let end = path.lastIndexOf('/'); end > 0;
      end = path.lastIndexOf('/', end - 1)) dirs.add(path.slice(0, end));
  }
  return [...dirs];
}

export async function openOmpSession({
  directory, screen, connect, fetchModel, modelsYaml, modelSelector,
  quick, signal, onPhase, onProgress,
}: OmpSessionOptions): Promise<OmpSession> {
  signal?.throwIfAborted();
  onPhase?.('Loading OMP CLI…');
  const [assets, project] = await Promise.all([
    loadOmpCliAssets({ ...(signal ? { signal } : {}),
      ...(onProgress ? { onProgress } : {}) }),
    stageOmpProject(directory, signal),
  ]);
  signal?.throwIfAborted();
  const files = new Map<string, Uint8Array | string>(
    mountOmpCliAssets(assets, ompCliMount));
  for (const [path, data] of project.files) files.set(path, data);
  files.set(`${ompAgentDirKey}/models.yml`, modelsYaml);
  onPhase?.('Starting OMP…');

  let inputReady = false;
  let announced = false;
  let cols = 80, rows = 24;
  let starting = true;
  let finished = false;
  let resolveDone!: (code: number | null) => void;
  let rejectDone!: (error: unknown) => void;
  const done = new Promise<number | null>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const queued: Uint8Array[] = [];
  const runtime = await connect({
    onOutput(fd, bytes) { channel.output(fd, bytes); },
    onInputReady(ready) {
      if (finished) return;
      inputReady = ready;
      if (!ready) return;
      if (!announced) {
        announced = true;
        onPhase?.('OMP is running.');
      }
      for (const bytes of queued) runtime.stdin(bytes);
      queued.length = 0;
    },
    onExit(code) { resolveDone(code); disconnect(); },
    fetchModel,
  });
  let closing: Promise<void> | undefined;

  function disconnect(): void {
    if (finished) return;
    finished = true;
    signal?.removeEventListener('abort', abort);
    queued.length = 0;
    channel.close();
    screen.disconnect();
  }

  function close(): Promise<void> {
    resolveDone(null);
    disconnect();
    return closing ??= runtime.close();
  }

  function abort(): void {
    void close().catch(() => {});
  }

  const channel = createOmpTerminalChannel(screen, bytes => {
    if (inputReady) runtime.stdin(bytes);
    else queued.push(bytes);
  }, (width, height) => {
    cols = width;
    rows = height;
    if (!starting) runtime.resize(cols, rows);
  });
  if (signal?.aborted) {
    await close();
    signal.throwIfAborted();
  }
  signal?.addEventListener('abort', abort, { once: true });
  screen.connect(channel.input);
  const launched = runtime.start({
    entry: `${ompCliMount}/${assets.entry}`,
    files,
    dirs: parentDirs(files),
    args: ['--model', modelSelector, ...(quick ? [
      '--no-tools', '--tools', 'read,write,edit,bash',
      '--system-prompt', 'You are a coding assistant in a temporary ' +
        'project copy. Follow project instructions. Use tools to inspect ' +
        'files before answering. Never invent file contents. ' +
        'Keep answers short. Do not access the network unless asked.',
    ] : [])],
    cwd: ompProjectCwd,
    env: {
      PI_CODING_AGENT_DIR: ompAgentDir,
      // The app already prepares and selects a local provider for this session.
      OMP_SKIP_SETUP: '1',
      HOME: ompHome,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    },
    cols,
    rows,
    allowProjectScripts: false,
  });
  starting = false;
  void launched.then(({ exitCode }) => {
    if (exitCode !== null) {
      resolveDone(exitCode);
      disconnect();
    }
  }, (error: unknown) => {
    rejectDone(error);
    disconnect();
  });
  return { done, close };
}
