// This trial ships without fetching a separate repository at build time.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';

const revision = '00151760ed493693cdfba6a618e539a547031924';
const files = {
  'src/activity-glass.mjs': '1b49ac92bbb59f5ed55a61ea9badd279c86135955e126fb768a826d773942194',
  'src/model-finishes.mjs': 'c7d3b264264379973498eea7ae5ced30df7d3d6f8d1cf4440087e9c161a5bba2',
  'components/model-glass-picker.ts': 'd4f8da75bff486a6073b10bbc84ebf2003e49840ef15f448386d9817c0ccf1c4',
};
for (const [name,digest] of Object.entries(files)) {
  const local = new URL('../public/'+name.replace(/^src\//,''),import.meta.url);
  const paths = process.argv[2] ? [local,join(process.argv[2],name)] : [local];
  for (const path of paths) {
    const actual = createHash('sha256').update(readFileSync(path)).digest('hex');
    if (actual !== digest) throw Error(name+' differs from '+revision);
  }
}
console.log('Verified the glass component and renderers at '+revision);
