import {isProjectEntry} from './project-snapshot.js';

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', {fatal:true});
export const ompLimits = Object.freeze({files:128, entries:2048, depth:16, fileBytes:32768, totalBytes:2*1024*1024, promptBytes:4096});
const pad = size => new Uint8Array((4 - size % 4) % 4);
export function cpio(files) {
  let inode = 0;
  const parts = [];
  for (const {name, data, mode} of [...files,{name:'TRAILER!!!', data:new Uint8Array(), mode:0}]) {
    const nameBytes = enc.encode(name + '\0');
    const header = enc.encode('070701' + [++inode,mode,0,0,1,0,data.byteLength,0,0,0,0,nameBytes.length,0]
      .map(n=>n.toString(16).padStart(8,'0')).join(''));
    parts.push(header,nameBytes,pad(header.length+nameBytes.length),data,pad(data.length));
  }
  return new Blob(parts,{type:'application/octet-stream'});
}

const directory = name => ({name,data:new Uint8Array(),mode:0o040755});
const translate = (path, data) => ({name:'tmp/omp-project/'+path,data,mode:0o100444});
export async function captureOMPProject(
  handle, prompt, signal, { allowUnselected = false } = {},
) {
  signal?.throwIfAborted();
  const task = enc.encode(prompt);
  if (task.length === 0 || task.length > ompLimits.promptBytes || prompt.includes('\0'))
    throw new Error('OMP requires a nonempty prompt of at most 4 KiB.');
  if (!handle && !allowUnselected) {
    throw new Error('Open a project folder before running OMP.');
  }
  const files = [directory('tmp'), directory('tmp/omp-project')];
  const allowedPaths = new Set();
  let copied = 0, entries = 0, skipped = 0;
  async function walk(folder, prefix, depth) {
    if (depth > ompLimits.depth) throw new Error('OMP text snapshot has more than 16 directory levels.');
    for await (const item of folder.values()) {
      signal?.throwIfAborted();
      if (++entries > ompLimits.entries) throw new Error('OMP text snapshot exceeds 2,048 folder entries.');
      if (!isProjectEntry(item.name) || !item.name.isWellFormed() || enc.encode(item.name).byteLength > 255) { skipped++; continue; }
      const path = prefix ? prefix + '/' + item.name : item.name;
      if (enc.encode(path).byteLength > 1024 || /[\r\n\t]/.test(path)) { skipped++; continue; }
      if (item.kind === 'directory') {
        files.push(directory('tmp/omp-project/'+path));
        await walk(item,path,depth+1);
      } else if (item.kind === 'file') {
        const file = await item.getFile();
        if (file.size > ompLimits.fileBytes || allowedPaths.size >= ompLimits.files || copied + file.size > ompLimits.totalBytes) { skipped++; continue; }
        const data = new Uint8Array(await file.arrayBuffer());
        signal?.throwIfAborted();
        if (data.length !== file.size) throw new Error('A project file changed while being copied.');
        if (data.includes(0)) { skipped++; continue; }
        try { dec.decode(data); } catch { skipped++; continue; }
        files.push(translate(path,data)); allowedPaths.add(path); copied+=data.length;
      }
    }
  }
  if (handle) {
    await walk(handle, '', 1);
    if (!allowedPaths.size) {
      throw new Error('No readable text files fit in this OMP project snapshot.');
    }
  }
  files.push({name:'tmp/omp-task',data:task,mode:0o100400});
  return {archive:cpio(files),allowedPaths,copied,skipped};
}
