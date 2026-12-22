import * as api from '@oh-my-pi/pi-natives';

const enums = [
  'AstMatchStrictness', 'DiffSide', 'DirectoryChangeAction', 'ProcessStatus',
  'ShellFsFileType', 'ShellFsMissing', 'ShellFsOp', 'ShellFsResolve', 'ShellSpeechOp',
  'TranscriptRecordKind', 'TranscriptStatsKey', 'DesktopKeyboardReturn', 'HeldFileKind',
  'IsoBackendKind', 'IsoChangeKind', 'KeyEventType', 'MacOSAppearance', 'ShellAccess',
  'TranscriptSource',
];
const id = name => `@oh-my-pi/pi-natives#${name}`;

export async function nativeGlobals() {
  const loaded = await import('@oh-my-pi/pi-natives');
  const observed = {};
  for (const name of enums) {
    const value = api[name];
    const members = Object.entries(value);
    if (value !== loaded[name] || !members.length || members.some(([, member]) =>
      typeof member !== 'number' && typeof member !== 'string')) {
      throw new Error(`Invalid runtime enum ${name}`);
    }
    observed[id(name)] = Object.fromEntries(members);
  }
  const version = api.__piNativesBuildVersion();
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`Invalid pinned addon build version: ${version}`);
  }
  observed[id('__piNativesBuildVersion')] = version;
  return observed;
}

export async function nativeGlobalsUnavailable() {
  const observed = {};
  for (const [name, args] of [
    ['__ompInstallTokioRuntime', []],
    ['__ompSetGrammarDir', ['/workspace/grammars']],
  ]) {
    const binding = api[name];
    // The native loader already guards these host hooks with typeof. The
    // browser adapter must never advertise either hook as callable.
    if (typeof binding !== 'undefined') throw new Error(`Unexpected browser binding ${name}`);
    try {
      binding(...args);
    } catch (error) {
      if (error.name !== 'TypeError' || error.message !== 'binding is not a function') throw error;
      observed[id(name)] = { callable: false, failure: [error.name, error.code ?? null, error.message] };
      continue;
    }
    throw new Error(`Unexpected successful invocation of ${name}`);
  }
  return observed;
}
