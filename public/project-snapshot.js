const entryLimit = 2048;
// Bound staging traffic, not the project. The guest's own filesystem
// determines how much of the selected directory can fit.
const batchBytes = 2 * 1024 * 1024;
const batchCommands = 128;
const depthLimit = 32;
const excludedNames = new Set([
  'node_modules', 'bower_components', 'vendor', 'venv', '__pycache__',
  'secrets', 'credentials', 'secret', 'credential', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa',
]);

export const projectExclusions = 'Dotfiles, dependency folders (node_modules, bower_components, vendor, venv, __pycache__), secret/credential names, SSH private-key names, and PEM/key/keystore files are excluded. Other files may still contain secrets; only open folders you trust.';

export function isProjectEntry(name) {
  const lower = name.toLowerCase();
  return name && !name.startsWith('.') && !/[\\/\0]/.test(name) && !excludedNames.has(lower)
    && !/^(?:secrets?|credentials?)[._-]/.test(lower)
    && !/\.(?:pem|key|p12|pfx|jks|keystore|kdbx)$/.test(lower);
}

const encoder = new TextEncoder();
const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";

// The indexed 9P files are staging data. Only the worker-generated script is
// interpreted; project file contents are copied as bytes, never executed here.
export async function stageProject(directory, createFile, copyBatch) {
  let entries = 0;
  let pendingBytes = 0;
  let pendingFiles = 0;
  let commands = [];
  async function flush() {
    if (!commands.length) return;
    await createFile('/copy-project', encoder.encode(
      ['set -e', 'cd /tmp/project-stage', ...commands, ''].join('\n')));
    await copyBatch();
    pendingBytes = pendingFiles = 0;
    commands = [];
  }
  async function walk(folder, parent, depth) {
    for await (const entry of folder.values()) {
      if (!isProjectEntry(entry.name)) continue;
      if (!entry.name.isWellFormed() || encoder.encode(entry.name).length > 255) {
        throw new Error('A project filename is not representable in Linux.');
      }
      if (++entries > entryLimit || depth > depthLimit) {
        throw new Error('Project exceeds 2,048 included entries or 32 path levels.');
      }
      const path = parent + '/' + entry.name;
      const destination = quote(path);
      if (commands.length === batchCommands) await flush();
      if (entry.kind === 'directory') {
        commands.push('mkdir ' + destination);
        await walk(entry, path, depth + 1);
      } else {
        const file = await entry.getFile();
        commands.push(': > ' + destination);
        for (let offset = 0; offset < file.size;) {
          if (pendingBytes === batchBytes || commands.length === batchCommands) await flush();
          const size = Math.min(batchBytes - pendingBytes, file.size - offset);
          const data = new Uint8Array(await file.slice(offset, offset + size).arrayBuffer());
          if (data.byteLength !== size) throw new Error('A project file could not be read completely.');
          const source = 'entry-' + ++pendingFiles;
          await createFile('/' + source, data);
          commands.push('cat /mnt/' + source + ' >> ' + destination);
          pendingBytes += size;
          offset += size;
        }
      }
    }
  }
  await walk(directory, '.', 1);
  await flush();
}

// Keep the guest's additions and edits. An approved host edit is only mirrored
// when the target is still a regular file with the original snapshot bytes.
export async function stageProjectEdit(path, before, after, id, createFile) {
  const parts = path.split('/');
  const target = quote('./' + parts.pop());
  const script = ['set -e', 'source=$1', '[ ! -L /tmp/workspace ] && cd /tmp/workspace || exit 3'];
  for (const part of parts) {
    const directory = quote('./' + part);
    script.push('[ ! -L ' + directory + ' ] && cd ' + directory + ' || exit 3');
  }
  script.push(
    'target=' + target,
    '[ ! -L "$target" ] && [ -f "$target" ] || exit 3',
    'cmp -s "$source-after" "$target" && exit 0',
    'cmp -s "$source-before" "$target" || { status=$?; [ "$status" -ne 1 ] && exit 2; exit 3; }',
    'temp=$(mktemp .k2-edit.XXXXXX)',
    'trap \'rm -f "$temp"\' EXIT',
    'cp -p "$target" "$temp"',
    'cat "$source-after" > "$temp"',
    '[ ! -L "$target" ] && [ -f "$target" ] && cmp -s "$source-before" "$target" || exit 3',
    'mv -fT "$temp" "$target"',
  );
  await createFile('/' + id + '-before', encoder.encode(before));
  await createFile('/' + id + '-after', encoder.encode(after));
  await createFile('/' + id + '-apply', encoder.encode(script.join('\n') + '\n'));
}
