// Pin the links to applets verified in the existing x86-64 v1 BusyBox.
// This is a trusted guest layer, separate from the selected project.
const applets = [
  'cp', 'find', 'grep', 'head', 'ls', 'mv', 'pwd', 'rm', 'sed', 'tail', 'uname',
] as const;

type Entry = { name: string; data: Uint8Array<ArrayBuffer>; mode: number };

export async function packTerminalCoreApplets(
  cpio: (entries: Entry[]) => Blob,
): Promise<Blob> {
  const target = new TextEncoder().encode('/usr/bin/busybox');
  const archive = cpio(applets.map(name => ({
    name: 'bin/' + name, mode: 0o120777, data: target,
  })));
  return new Response(archive.stream()
    .pipeThrough(new CompressionStream('gzip'))).blob();
}
