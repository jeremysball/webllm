import assert from 'node:assert/strict';
import {test} from 'node:test';
import {activeRange, newTrack, record} from '../public/reply-track.js';

test('every snapshot is visible synchronously, including fractional arrivals',()=>{
  const track = newTrack();
  let text = '';
  for (const [now,delta] of [[325.1,'On'],[328.5,'e'],[368.8,' 🌊'],[369,'!']]) {
    text += delta;
    record(track,text,now);
    const {end} = activeRange(track.events,now-track.origin);
    assert.equal(track.events[end-1].end,text.length);
    assert.equal(track.text,text);
  }
  assert.equal(track.events.length,2);
  assert.equal(track.events[1].len,3);
  assert.deepEqual(activeRange(track.events,0),{first:0,end:0});
  assert.deepEqual(activeRange(track.events,track.duration),{first:2,end:2});
});

test('identical snapshots do not add events and rewrites drop old offsets',()=>{
  const track = newTrack();
  record(track,'very old',1);
  record(track,'very old',400);
  assert.equal(track.events.length,1);
  record(track,'new',500);
  assert.deepEqual(track.events,[{at:100,len:3,end:3}]);
  record(track,'',510);
  assert.deepEqual(track,newTrack());
});

test('compaction bounds the index without losing arrivals or offsets',()=>{
  const track = newTrack();
  for(let n=1;n<=5000;n++)record(track,'a'.repeat(n),n*30);
  assert.ok(track.events.length<=4096);
  assert.equal(track.events.reduce((total,e)=>total+e.len,0),5000);
  assert.equal(track.events.at(-1).end,5000);
});
