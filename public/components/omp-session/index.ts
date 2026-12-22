// Run the stock OMP CLI against the local K2 model.

import type { Wllama } from '@wllama/wllama';
import {
  createOmpK2Provider, ompK2ModelsYAML,
} from '../omp-provider/k2.ts';
import { connectRunBun } from '../runbun/session.js';
import type { OwnerRecorder } from '../runtime-diagnostics.js';
import type { OmpTerminalScreen } from './contract.ts';
import { openOmpSession } from './session.ts';
import type { OmpSession } from './session.ts';

export interface BrowserOmpCliOptions {
  directory: FileSystemDirectoryHandle;
  screen: OmpTerminalScreen;
  model: Wllama;
  diagnostics: OwnerRecorder;
  signal?: AbortSignal;
  onPhase?: (label: string) => void;
  onProgress?: (loaded: number, files: number) => void;
}

export function openBrowserOmpCli(
  options: BrowserOmpCliOptions,
): Promise<OmpSession> {
  return openOmpSession({
    directory: options.directory,
    screen: options.screen,
    connect: host => connectRunBun({
      ...host, frameUrl: new URL('runbun/', document.baseURI).href,
    }),
    fetchModel: createOmpK2Provider(options.model, options.diagnostics),
    modelsYaml: ompK2ModelsYAML,
    modelSelector: 'browser-k2/k2',
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onPhase ? { onPhase: options.onPhase } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });
}

export type { OmpSession } from './session.ts';
export type { OmpTerminalScreen } from './contract.ts';
