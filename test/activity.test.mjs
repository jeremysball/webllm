import test from 'node:test';
import assert from 'node:assert/strict';
import {activity, attachActivity, pulseEnergy} from '../public/activity.js';
import {completeChat} from '../public/components/generation.ts';

test('F6: composer advances and resets when the canvas has no 2D context', t => {
  const picker = {hidden: false};
  const press = {
    phase: 'idle',
    begin() { this.phase = 'waiting'; },
    first() { this.phase = 'writing'; },
    reset() { this.phase = 'idle'; },
  };
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {configurable: true, value: {
    querySelector: selector => ({'lw-model-glass': picker, 'lw-press': press})[selector],
  }});
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });
  const a = attachActivity({getContext: () => null});
  assert.equal(picker.hidden, true);
  press.begin();
  a.begin();
  assert.equal(press.phase, 'waiting');
  a.update({tokens: 1});
  assert.equal(press.phase, 'writing');
  a.end(true);
  assert.equal(press.phase, 'idle');
  press.begin();
  a.begin();
  a.end(false);
  assert.equal(press.phase, 'idle');
});

test('ONNX loading, prefill and output follow model reports', () => {
  const a = activity();
  assert.equal(a.phase, 'idle');
  a.begin();
  a.transfer({loaded: 8, total: 32});
  assert.deepEqual([a.phase, a.fraction], ['loading', 0.25]);
  a.update({run: {setup: true}});
  assert.equal(a.phase, 'loading');
  a.update({prompt: {processed: 4, total: 16}, tokens: 0});
  assert.equal(a.phase, 'processing');
  a.update({tokens: 1, reasoning: 'a'});
  assert.deepEqual([a.phase, a.pulses], ['generating', 1]);
  a.update({tokens: 1, text: ''});
  assert.equal(a.pulses, 1);
  a.update({tokens: 5, text: 'Yes'});
  assert.equal(a.pulses, 5);
  a.end(true);
  assert.equal(a.phase, 'complete');
  a.update({tokens: 7});
  assert.equal(a.phase, 'complete');
  a.reset();
  assert.equal(a.phase, 'idle');
});

test('wllama deltas without counts drive the same display and stop cleanly', async () => {
  const a = activity();
  a.begin();
  const phases = [];
  const engine = {createChatCompletion({onData}) {
    onData({prompt_progress: {processed:1,total:4}});
    onData({choices:[{delta:{reasoning_content:'x'}}]});
    onData({choices:[{delta:{content:'yes'}}]});
    onData({choices:[{finish_reason:'stop'}]});
  }};
  await completeChat(engine, {messages:[]}, data => {
    a.update(data);
    phases.push([a.phase,a.pulses]);
  });
  assert.deepEqual(phases, [['processing',0],['generating',1],
    ['generating',2],['generating',2],['generating',2]]);
  a.end(false);
  assert.equal(a.phase,'idle');
  a.begin();
  assert.deepEqual([a.phase, a.pulses, a.fraction], ['loading',0,null]);
});

test('a token after frame start cannot overdrive or hide the lens', () => {
  assert.equal(pulseEnergy(90, 100), 1);
  assert.equal(pulseEnergy(340, 100), .5);
  assert.equal(pulseEnergy(900, 100), 0);
});

import {glassSettings,previewFrame} from '../public/glass-settings.js';
test('glass deep links override valid saved choices and recover corrupt data', () => {
  assert.deepEqual(glassSettings(null,''),{
    drive:0, finish:'original', bloom:100, motion:100, intensity:100,
  });
  assert.deepEqual(glassSettings({
    finish:'echo', bloom:500, motion:-23, intensity:NaN,
  },'#glass=eclipse'),{
    drive:0, finish:'eclipse', bloom:150, motion:0, intensity:100,
  });
  assert.equal(glassSettings({finish:'constructor'},'#glass=0').finish,
    'original');
});
test('preview reports phase and pulse ages without opening a model run', () => {
  const state=activity();
  assert.equal(previewFrame(1000).phase,'processing');
  assert.deepEqual(previewFrame(1190).ages,[.09,0]);
  assert.equal(previewFrame(1990).phase,'generating');
  assert.equal(previewFrame(3700).phase,'complete');
  assert.equal(state.phase,'idle');
});

test('overdrive works with new links, old preferences and explicit off',()=>{
  assert.equal(glassSettings({motion:75},'').drive,0);
  assert.equal(glassSettings({},'#glass=echo&drive=all').drive,7);
  assert.equal(glassSettings({drive:7},'#drive=off').drive,0);
  assert.equal(glassSettings({drive:5},'').drive,5);
  assert.equal(glassSettings({},'#drive=color,glass').drive,6);
});
