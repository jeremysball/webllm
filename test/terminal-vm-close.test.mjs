import assert from 'node:assert/strict';
import {test} from 'node:test';
import {settleTerminalVM} from '../public/guest-terminal-transport.js';

test('close settles before missing init and destroys a late native VM', async () => {
  let ready;
  const initial = new Promise(resolve => { ready = resolve; });
  let destroyed = 0;
  await settleTerminalVM(initial, () => { destroyed++; }, 1);
  assert.equal(destroyed, 0);
  ready(true);
  await initial;
  assert.equal(destroyed, 1);
});

test('failed and normally loaded VMs close independently', async () => {
  let destroyed = 0;
  const destroy = () => { destroyed++; };
  await settleTerminalVM(false, destroy);
  assert.equal(destroyed, 0);
  await settleTerminalVM(Promise.resolve(true), destroy);
  assert.equal(destroyed, 1);
});
