// This trial ships without fetching a separate repository at build time.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';

const revision = 'cfbea4d82ea780ef9fc42cb97be0096ffd5c3c7e';
const files = {
  'src/water-resolve.mjs': 'd9babaa5a5c433b147b59450314864c440e55d12b0271b9152070be633bcfb3c',
  'src/water-state.mjs': '375066a1433d777dce182eeff239c7ecaa27013f3b6d2ca95715ec35c694e9f7',
  'src/standing-wave.mjs': '71977508339a6480420538dd53c215040995442b7e1871c540dc307fd8110c79',
  'src/cold-press.mjs': 'dadb0c6f38a52c609227b97dfd753320b0834d9d4c2f89801880064a1b126fd1',
  'src/overdrive.mjs': '317e42d4e6f6293a8b9926701f9c0aef859283eb2aab7c1249181fca13d4eaef',
  'src/activity-glass.mjs': '1b49ac92bbb59f5ed55a61ea9badd279c86135955e126fb768a826d773942194',
  'src/model-finishes.mjs': '8aaf87e0884d2f01264f81a08ed7ba5448dbccd6b2c633770e795ba55836b8b7',
  'components/model-glass-picker.ts': 'cf5faada48d64544e24780ade753979f7dd88a69884bc860c6d86b07847688ab',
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
