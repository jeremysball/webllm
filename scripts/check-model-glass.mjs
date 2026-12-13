// This trial ships without fetching a separate repository at build time.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';

const revision = '80a4581dc8c95c0e5979688530a0c80b4264bfc2';
const files = {
  'src/cold-press.mjs': '002a8b299e0334dfb123dbf461a3b5826c8334bdd7e0209276d78d68fae26e4e',
  'src/overdrive.mjs': '317e42d4e6f6293a8b9926701f9c0aef859283eb2aab7c1249181fca13d4eaef',
  'src/activity-glass.mjs': '1b49ac92bbb59f5ed55a61ea9badd279c86135955e126fb768a826d773942194',
  'src/model-finishes.mjs': '8aaf87e0884d2f01264f81a08ed7ba5448dbccd6b2c633770e795ba55836b8b7',
  'components/model-glass-picker.ts': 'c3178a063c0b724b6cf3cd270eaeb7508857f2b9fd6194a00db982e4dbfd2a23',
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
