// The path the app is served from. Local development uses /wllama/ (see
// server.mjs and public/index.html); the Pages workflow builds with
// WEBLLM_PAGES_BASE=/webllm/ because the artifact is mounted there.
export const defaultPagesBase = '/wllama/';

const basePattern = /^\/(?:[A-Za-z0-9._~-]+\/)*$/;

export function resolvePagesBase(environment = process.env) {
  const configured = environment.WEBLLM_PAGES_BASE;
  if (configured === undefined) return defaultPagesBase;
  if (typeof configured !== 'string' || !basePattern.test(configured) ||
      configured.split('/').some(segment => segment === '.' || segment === '..')) {
    throw new Error('WEBLLM_PAGES_BASE must be an absolute path ending in "/"' +
      ' (for example "/webllm/"), got: ' + JSON.stringify(configured));
  }
  return configured;
}

// The template always carries the local base; rewriting it here (before the
// release hash is computed in build.mjs) keeps the served <base>, the
// bundle define, and the offline release in agreement. Fail loudly when
// the anchor drifts instead of silently shipping the local base.
export function applyPagesBase(html, base) {
  const template = '<base href="' + defaultPagesBase + '">';
  if (!html.includes(template) ||
      html.indexOf(template) !== html.lastIndexOf(template)) {
    throw new Error('Expected exactly one <base href="' + defaultPagesBase +
      '"> in the index template.');
  }
  return html.replace(template, '<base href="' + base + '">');
}
