import {privateIPv4} from './lan-wire.js';

// SDP is transferred out of band as text, never through a URL or a relay.
// DTLS authenticates the SDP fingerprints and encrypts the data channel.
export const invitationMs = 120_000;
export const grantMs = 600_000;
const maxSdp = 12_288;
const prefix = 'TABRUN1.';

export async function signalCode({id, expires, description}) {
  const input = JSON.stringify({id, expires, type:description.type, sdp:description.sdp});
  const stream = new Blob([input]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return prefix + btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}

export async function readSignal(value, type) {
  const code = value.trim();
  if (code.length > 8192 || !/^TABRUN1\.[A-Za-z0-9_-]+$/.test(code)) throw new Error('Invalid pairing code.');
  const bytes = Uint8Array.from(atob(code.slice(prefix.length).replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0));
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  let size = 0, json = '';
  const decoder = new TextDecoder('utf-8',{fatal:true});
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxSdp) throw new Error('Invalid pairing code.');
      json += decoder.decode(value,{stream:true});
    }
  } finally { await reader.cancel(); }
  const packet = JSON.parse(json + decoder.decode());
  if (packet?.type !== type || typeof packet.id !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(packet.id) ||
      !Number.isSafeInteger(packet.expires) || typeof packet.sdp !== 'string') throw new Error('Invalid pairing code.');
  fingerprint(packet.sdp);
  for (const line of packet.sdp.split('\r\n')) {
    if (!/^a=candidate:/i.test(line)) continue;
    const fields = line.split(/ +/);
    if (fields[6] !== 'typ' || fields[7] !== 'host' || !localAddress(fields[4])) {
      throw new Error('Expected direct local ICE candidates.');
    }
  }
  return packet;
}

function localAddress(address) {
  if (!address) return false;
  if (/^[a-z0-9-]{1,63}\.local$/i.test(address) || address === '::1' ||
      /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):[0-9a-f:]+$/i.test(address)) return true;
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(address) ||
      address.split('.').some(part => Number(part) > 255 || String(Number(part)) !== part)) return false;
  const [a,b] = address.split('.').map(Number);
  return privateIPv4(address) || a === 127 || (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127);
}

function fingerprint(sdp) {
  if (!/^(?:[ -~]+\r\n)+$/.test(sdp)) throw new Error('Invalid SDP line endings.');
  const lines = sdp.split('\r\n');
  const prints = lines.filter(line => /^a=fingerprint:/i.test(line));
  const media = lines.filter(line => /^m=/i.test(line));
  if (prints.length !== 1 || !/^a=fingerprint:sha-256 (?:[A-Fa-f0-9]{2}:){31}[A-Fa-f0-9]{2}$/.test(prints[0]) ||
      media.length !== 1 || !/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0])) {
    throw new Error('Invalid pairing code.');
  }
  return prints[0].slice('a=fingerprint:sha-256 '.length).replaceAll(':','').toLowerCase();
}

function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('');
}

export async function verifyPeer(peer, sdp) {
  const certificate = peer.sctp?.transport.getRemoteCertificates()[0];
  if (!certificate) return false;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',certificate));
  return hex(digest) === fingerprint(sdp);
}

export async function pairIdentity(id, offer, answer) {
  const value = ['tabrun-testing-v1',id,fingerprint(offer),fingerprint(answer)].join('\n');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));
  return hex(digest.subarray(0,16)).match(/.{4}/g).join(' ');
}

export async function gatherSignal(peer, description, signal) {
  await peer.setLocalDescription(description);
  signal.throwIfAborted();
  if (peer.iceGatheringState !== 'complete') {
    await new Promise((resolve,reject) => {
      signal.addEventListener('abort',() => reject(signal.reason),{once:true});
      peer.addEventListener('icegatheringstatechange',() => {
        if (peer.iceGatheringState === 'complete') resolve();
      },{signal});
    });
  }
  return peer.localDescription;
}
