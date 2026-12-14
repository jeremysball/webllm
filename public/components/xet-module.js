export function loadXetModule() {
  // Optional static asset may be absent on an HTTP-only deployment.
  return import(new URL('xet/xet-stream.js', document.baseURI).href);
}
