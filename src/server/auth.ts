import crypto from 'node:crypto';

/** 128-bit URL-safe random identifier (invite links, internal ids). */
export function randomId(bytes = 16): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** High-entropy seat credential. Only its hash is stored server-side. */
export function newCredential(): string {
  return crypto.randomBytes(32).toString('base64url');
}

// A fast hash is sufficient because credentials carry 256 bits of entropy.
export function hashCredential(credential: string): string {
  return crypto.createHash('sha256').update(credential).digest('hex');
}

export function seatCookieName(inviteId: string): string {
  return `th_${inviteId}`;
}

export const TABLE_NUMBER_MIN = 100_000;
export const TABLE_NUMBER_MAX = 999_999;

/** Random six-digit table number (no leading zero) used in invite and observer links. */
export function randomTableNumber(): string {
  return String(crypto.randomInt(TABLE_NUMBER_MIN, TABLE_NUMBER_MAX + 1));
}

/** A six-digit table number, or a legacy random invite id from before table numbers. */
export function isInviteId(value: unknown): value is string {
  return typeof value === 'string' && (/^[1-9]\d{5}$/.test(value) || /^[A-Za-z0-9_-]{16,64}$/.test(value));
}
