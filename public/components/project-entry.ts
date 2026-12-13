const excludedNames: Record<string, true> = {
  node_modules: true, bower_components: true, vendor: true, venv: true,
  __pycache__: true, secrets: true, credentials: true, secret: true,
  credential: true, id_rsa: true, id_ed25519: true, id_ecdsa: true,
  id_dsa: true,
  'bunfig.toml': true,
};

export const projectExclusions = 'Dotfiles, dependency folders ' +
  '(node_modules, bower_components, vendor, venv, __pycache__), ' +
  'Bun executable config (bunfig.toml), secret/credential names, ' +
  'SSH private-key names, and PEM/key/keystore files are excluded. ' +
  'Other files may still contain secrets; only open folders you trust.';

export function isProjectEntry(name: string): boolean {
  const lower = name.toLowerCase();
  return name.length > 0 && !name.startsWith('.') &&
    !/[\\/]/.test(name) && !name.includes('\0') &&
    !Object.hasOwn(excludedNames, lower) &&
    !/^(?:secrets?|credentials?)[._-]/.test(lower) &&
    !/\.(?:pem|key|p12|pfx|jks|keystore|kdbx)$/.test(lower);
}
