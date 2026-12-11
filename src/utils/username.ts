import { createHash } from 'node:crypto';

const RESERVED_USERNAMES = ['system', 'admin', 'guest', 'root'];

export const checkReservedUsername = (username: string): string | null =>
  RESERVED_USERNAMES.includes(username.toLowerCase())
    ? `Username "${username}" is reserved and cannot be used`
    : null;

/** Account handles are also URL segments and keys in settings maps. */
export const feishuUsernameCandidates = (name: string, ssoUserId: string): string[] => {
  const suffix = createHash('sha256').update(ssoUserId).digest('hex').slice(0, 12);
  const cleaned = name
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N} ._@-]+/gu, '-')
    .trim();
  const base = Array.from(cleaned).slice(0, 240).join('').trim();
  const unique = `${base || 'feishu'}-${suffix}`;
  if (!base || /^\.+$/.test(base) || checkReservedUsername(base) || base in Object.prototype) {
    return [unique];
  }
  return [base, unique];
};
