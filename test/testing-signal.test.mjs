import assert from 'node:assert/strict';
import {test} from 'node:test';
import {pairIdentity, readSignal, signalCode} from '../public/testing-signal.js';

const id = 'cdbebfa0-698f-46a7-aa60-2c021cf28488';
const fingerprint = value => `a=fingerprint:sha-256 ${Array(32).fill(value).join(':')}\r\n`;
const candidate = (address,type='host') =>
  `a=candidate:1 1 udp 2122260223 ${address} 51234 typ ${type}\r\n`;
const base = value => 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n' + fingerprint(value);
const pack = (sdp,type='offer') => signalCode({id,expires:12,description:{type,sdp}});

test('a canonical private offer round-trips; ambiguous SDP and nonlocal routes fail closed',async () => {
  const sdp = base('AB') + candidate('192.168.1.2') + candidate('20a-32b.local');
  assert.deepEqual(await readSignal(await pack(sdp),'offer'),{id,type:'offer',expires:12,sdp});
  for (const bad of [base('AB') + fingerprint('CD'), sdp.replace('\r\n','\n'),
    sdp + candidate('192.168.1.2','relay'), sdp + candidate('198.51.100.5')]) {
    await assert.rejects(readSignal(await pack(bad),'offer'),/Invalid|direct local/);
  }
  await assert.rejects(readSignal(await pack(sdp,'answer'),'offer'),/Invalid pairing/);
  await assert.rejects(readSignal(await pack(sdp + 'x'.repeat(13_000)),'offer'),/Invalid pairing/);
});

test('verification code binds the invitation and both ordered DTLS fingerprints',async () => {
  const pair = await pairIdentity(id,base('AB'),base('CD'));
  assert.equal(pair,'ce85 b0a6 df84 08ed c922 b73e 1fef bdd2');
  assert.notEqual(await pairIdentity(id,base('CD'),base('AB')),pair);
  assert.notEqual(await pairIdentity('cdbebfa0-698f-46a7-aa60-2c021cf28489',base('AB'),base('CD')),pair);
});
