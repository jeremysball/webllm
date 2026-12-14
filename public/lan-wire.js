// Fixed LAN messages only. The pairing key never crosses the wire.
const encoder = new TextEncoder();
const hex = bytes => Array.from(bytes, x => x.toString(16).padStart(2,'0')).join('');
function bytes(text) {
  if (typeof text !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(text)) {
    throw new Error('Invalid pairing data');
  }
  return Uint8Array.from(text.match(/../g), s=>parseInt(s,16));
}
export function lanKey(secret) {
  if (secret.length !== 32) throw new Error('Use a 32 digit hex pairing key.');
  return crypto.subtle.importKey('raw', bytes(secret), 'AES-GCM', false,
    ['encrypt','decrypt']);
}
export function privateIPv4(ip) {
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) &&
    ip.split('.').length === 4 &&
    ip.split('.').every(n=>String(Number(n))===n && Number(n)>=0 && Number(n)<256 &&
      Number.isInteger(Number(n)));
}
export async function seal(key, label, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt({name:'AES-GCM',iv,
    additionalData:encoder.encode(label)},key,encoder.encode(JSON.stringify(data)));
  return hex(iv) + hex(new Uint8Array(body));
}
export async function open(key, label, data) {
  if (data.length > 1024) throw new Error('Oversized message');
  const body = await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(data.slice(0,24)),
    additionalData:encoder.encode(label)},key,bytes(data.slice(24)));
  return JSON.parse(new TextDecoder().decode(body));
}
