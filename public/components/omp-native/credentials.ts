// Linux/VFS basename policy from native v19.4.11, shell/change_privacy.rs.
const examples: Record<string, true> = {
  ".env.example": true, ".env.sample": true, ".env.template": true, ".env.dist": true,
};
const credentials: Record<string, true> = {
  ".env": true, ".envrc": true, ".netrc": true, ".npmrc": true, ".pypirc": true,
  ".pgpass": true, ".boto": true, ".s3cfg": true, ".dockercfg": true,
  ".git-credentials": true, ".htpasswd": true, htpasswd: true, credentials: true,
  "credentials.json": true, "client_secret.json": true, "service-account.json": true,
  id_rsa: true, id_dsa: true, id_ecdsa: true, id_ed25519: true,
};
// The terminal lookahead requires the actual end of the basename, unlike `$`
// which also matches before a final newline. Suffix checks are case-insensitive.
const credentialSuffix = /\.(?:pem|key|p12|pfx|jks|keystore|bks|ppk|kdbx|gpg|pgp|asc|der|crt|cer|tfvars(?:\.json)?|tfstate(?:\.backup)?)(?![\s\S])/i;

export function isCredentialFileName(name: string): boolean {
  return name.startsWith(".env.") ? !Object.hasOwn(examples, name) :
    Object.hasOwn(credentials, name) || credentialSuffix.test(name);
}
