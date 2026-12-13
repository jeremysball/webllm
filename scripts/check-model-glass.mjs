// This trial ships without fetching a separate repository at build time.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';

const revision = '667f3155ef895c244fc7c61aaf58e23f843a73d3';
const files = {
  'src/water-resolve.mjs': 'd9babaa5a5c433b147b59450314864c440e55d12b0271b9152070be633bcfb3c',
  'src/water-state.mjs': '375066a1433d777dce182eeff239c7ecaa27013f3b6d2ca95715ec35c694e9f7',
  'src/standing-wave.mjs': '929f408a08b77a60eaaadfc29314d041d773c88db5d7b2b871727d180b4aec1c',
  'src/cold-press.mjs': '70e8f8940b7d17f9f0e1cec5f0c8632e72eadd9390a9bccf7b1b30f07432b19b',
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
