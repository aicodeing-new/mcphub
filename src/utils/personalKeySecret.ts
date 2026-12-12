import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { BearerKey } from '../types/index.js';
import { bearerKeyMatches, hashBearerToken } from './bearerKeyToken.js';

// Keep credential bindings and personal MCP keys in separate cryptographic domains.
const prefix = 'sealed:v1:';
const masterKey = (): Buffer | undefined => {
  const encoded = process.env.MCPHUB_CREDENTIAL_ENCRYPTION_KEY;
  if (!encoded) return undefined;
  const bytes = Buffer.from(encoded, 'base64');
  return bytes.length === 32 && bytes.toString('base64') === encoded ? bytes : undefined;
};

export const personalKeyEncryptionEnabled = (): boolean => !!masterKey();

const deriveKey = (master: Buffer, owner: string, digest: string) =>
  Buffer.from(
    hkdfSync('sha256', master, digest, JSON.stringify(['mcphub.personal-key.v1', owner]), 32),
  );

// Only MCPHub-issued personal tokens are eligible. Unconfigured installations retain
// the existing hash-only behavior, including across upgrades and rotations.
export function sealPersonalKey(
  key: Pick<BearerKey, 'kind' | 'owner'>,
  token: string,
): string | undefined {
  if (key.kind !== 'user' || !key.owner || !/^mcphub_[0-9a-f]{64}$/.test(token)) return;
  const master = masterKey();
  if (!master) return;
  const iv = randomBytes(12);
  const secret = deriveKey(master, key.owner, hashBearerToken(token));
  const cipher = createCipheriv('aes-256-gcm', secret, iv);
  const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return prefix + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

export function unsealPersonalKey(key: BearerKey): string {
  const master = masterKey();
  if (
    key.kind !== 'user' ||
    !key.owner ||
    !key.tokenHash ||
    !key.tokenCiphertext?.startsWith(prefix) ||
    !master
  )
    throw new Error('Personal key unavailable');
  const payload = Buffer.from(key.tokenCiphertext.slice(prefix.length), 'base64');
  const secret = deriveKey(master, key.owner, key.tokenHash);
  const decipher = createDecipheriv('aes-256-gcm', secret, payload.subarray(0, 12));
  decipher.setAuthTag(payload.subarray(12, 28));
  const token = Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString(
    'utf8',
  );
  if (!bearerKeyMatches(key, token)) throw new Error('Personal key mismatch');
  return token;
}
