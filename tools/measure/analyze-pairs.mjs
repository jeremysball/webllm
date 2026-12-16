#!/usr/bin/env node
// Usage: node tools/measure/analyze-pairs.mjs <runs.json>
// Input: {seed, bootstraps, runs}. Prints the paired analysis as JSON.
// Exit 0 on success, 2 with {error: <code>} on a coded refusal
// (duplicate-run, unpaired-run, cross-family-pooling, invalid-run).
import {readFileSync} from 'node:fs';
import {analyzePairs} from './analysis.mjs';

const path = process.argv[2];
if (!path) {
  console.log(JSON.stringify({error: 'invalid-run', message: 'missing input path'}));
  process.exit(2);
}
let input;
try {
  input = JSON.parse(readFileSync(path, 'utf8'));
} catch (error) {
  console.log(JSON.stringify({error: 'invalid-run', message: String(error.message ?? error)}));
  process.exit(2);
}
try {
  const result = analyzePairs(input.runs, {
    seed: input.seed,
    bootstraps: input.bootstraps,
  });
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
} catch (error) {
  console.log(JSON.stringify({error: error.code ?? 'invalid-run', message: String(error.message ?? error)}));
  process.exit(2);
}
