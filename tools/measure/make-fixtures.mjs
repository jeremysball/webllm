#!/usr/bin/env node
// Usage: node tools/measure/make-fixtures.mjs [output.json]
// Prints (or writes) the deterministic tabrun-measure/v1 fixture
// manifest. Seeded token ids are mechanics fixtures only: they are not
// tokenizer-valid text and cannot ground correctness expectations.
import {writeFileSync} from 'node:fs';
import {buildFixtureManifest} from './fixtures.mjs';

const manifest = buildFixtureManifest();
const text = JSON.stringify(manifest, null, 2);
const out = process.argv[2];
if (out) {
  writeFileSync(out, `${text}\n`);
} else {
  console.log(text);
}
