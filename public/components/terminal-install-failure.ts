// Names the stage of a Terminal package install that failed. A stage error
// carries only a closed stage name and a closed error class for diagnostics;
// its message is for the person's own screen and is never blank.
import {classifyError, readableFailure} from './runtime-diagnostics.js';
import type {ErrorClass, InstallStage} from './runtime-diagnostics.js';

const stageSentence: Record<InstallStage, string> = {
  open: 'Could not open browser storage for the Terminal runtime.',
  fetch: 'Could not download the Terminal ZIP.',
  hash: 'The Terminal ZIP failed its SHA-256 verification.',
  extract: 'Could not read the Terminal ZIP.',
  commit: 'Could not save the Terminal runtime to browser storage.',
  status: 'Could not read which Terminal runtime is installed.',
};

export class InstallStageError extends Error {
  readonly stage: InstallStage;
  readonly errorClass: ErrorClass;

  constructor(stage: InstallStage, cause: unknown) {
    const errorClass = classifyError(cause);
    super(
      `${stageSentence[stage]} ${readableFailure(cause)} ` +
        `(${stage}: ${errorClass})`,
      {cause},
    );
    this.name = 'InstallStageError';
    this.stage = stage;
    this.errorClass = errorClass;
  }
}

// A revoked Proxy throws on instanceof, so reading a thrown value is guarded.
function stageError(value: unknown): InstallStageError | undefined {
  try {
    return value instanceof InstallStageError ? value : undefined;
  } catch {
    return undefined;
  }
}

// An error already named by an inner stage keeps that name.
export function stageFailure(
  stage: InstallStage, error: unknown,
): InstallStageError {
  return stageError(error) ?? new InstallStageError(stage, error);
}

export async function inStage<T>(
  stage: InstallStage, work: () => T | Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error: unknown) {
    throw stageFailure(stage, error);
  }
}

export interface FailureReport {
  readonly text: string;
  readonly stage: InstallStage | undefined;
  readonly errorClass: ErrorClass;
}

// The text is never blank: the label and a sentence always follow the colon.
export function describeFailure(label: string, error: unknown): FailureReport {
  const staged = stageError(error);
  const detail = staged ? staged.message : readableFailure(error);
  return {
    text: `${label}: ${detail}`,
    stage: staged?.stage,
    errorClass: staged ? staged.errorClass : classifyError(error),
  };
}
