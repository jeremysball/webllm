import {
  captureScopedOmpProject, encodeOmpPrompt,
} from './components/omp-project.ts';

const enc = new TextEncoder();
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
  const task = encodeOmpPrompt(prompt);
  if (!handle && !allowUnselected) {
    throw new Error('Open a project folder before running OMP.');
  }
  const files = [directory('tmp'), directory('tmp/omp-project')];
  let allowedPaths = new Set();
  let copied = 0, skipped = 0;
  if (handle) {
    const project = await captureScopedOmpProject(handle, signal, path => {
      files.push(directory('tmp/omp-project/'+path));
    });
    allowedPaths = new Set(project.files.keys());
    ({copied, skipped} = project);
    for (const [path, data] of project.files) files.push(translate(path, data));
  }
  files.push({name:'tmp/omp-task',data:task,mode:0o100400});
  return {archive:cpio(files),allowedPaths,copied,skipped};
}
