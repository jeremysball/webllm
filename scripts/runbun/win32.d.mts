import type { PlatformPath } from 'node:path';
import type posix from './path';

type Win32Path = Omit<PlatformPath, 'posix' | 'win32'> & {
  posix: typeof posix;
  win32: Win32Path;
};

export default function createWin32Path(cwd: () => string): Win32Path;
