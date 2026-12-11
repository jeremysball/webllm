import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createDecodeTimings} from '../public/webnn-timing.js';
test('median excludes invalid samples and retains only the last bounded decode window',()=>{
 const stats=createDecodeTimings(3, 0);
 assert.equal(stats.add(undefined),undefined);
 assert.deepEqual(stats.add(4900),{medianMs:4900,samples:1});
 assert.deepEqual(stats.add(100),{medianMs:2500,samples:2});
 assert.deepEqual(stats.add(200),{medianMs:200,samples:3});
 assert.deepEqual(stats.add(250),{medianMs:200,samples:3});
});
