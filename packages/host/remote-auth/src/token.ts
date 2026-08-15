/**
 * Stateless session-token and pairing-code primitives for the remote pairing
 * gate. Tokens are HMAC-SHA256 over the versioned expiry payload, signed with
 * the deployment secret: verification never consults durable or shared state,
 * so a server restart neither revokes outstanding tokens nor loses pairing
 * bookkeeping beyond the in-memory code.
 * @module @deepseek-ai/dsh-host-remote-auth/token
 */

import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'

const TOKEN_VERSION = 'v1'

/** Digit count of a pairing code: six, so the code is short enough to type but not to guess. */
export const PAIRING_CODE_LENGTH = 6

/**
 * Sign one expiring session token.
 * @param secret - the deployment secret.
 * @param nowMs - current wall-clock time.
 * @param ttlSeconds - token lifetime from now.
 * @returns `v1.<expiresAtSeconds>.<base64url mac>` over the versioned payload.
 */
export function signToken(secret: string, nowMs: number, ttlSeconds: number): string {
  const expiresAt = Math.floor(nowMs / 1000) + ttlSeconds
  const payload = `${TOKEN_VERSION}.${String(expiresAt)}`
  const mac = createHmac('sha256', secret).update(payload).digest('base64url')
  return `${payload}.${mac}`
}

/**
 * Verify one session token against the secret and the current time.
 * @param secret - the deployment secret.
 * @param token - token text as received from the wire.
 * @param nowMs - current wall-clock time.
 * @returns true only for a well-formed, unexpired token with a matching MAC.
 */
export function verifyToken(secret: string, token: string, nowMs: number): boolean {
  const parts = token.split('.')
  if (parts.length !== 3) return false
  const [version, expiresRaw, macRaw] = parts
  if (version !== TOKEN_VERSION || expiresRaw === undefined || macRaw === undefined) return false
  if (!/^\d+$/.test(expiresRaw)) return false
  const expiresAt = Number(expiresRaw)
  if (!Number.isSafeInteger(expiresAt) || expiresAt * 1000 <= nowMs) return false
  const expected = createHmac('sha256', secret).update(`${TOKEN_VERSION}.${String(expiresAt)}`).digest()
  const provided = Buffer.from(macRaw, 'base64url')
  return provided.length === expected.length && timingSafeEqual(provided, expected)
}

/**
 * Mint one random six-digit pairing code.
 * @returns zero-padded digit string of {@link PAIRING_CODE_LENGTH} digits.
 */
export function mintPairingCode(): string {
  return String(randomInt(10 ** (PAIRING_CODE_LENGTH - 1), 10 ** PAIRING_CODE_LENGTH))
}

/**
 * Compare a submitted pairing code against the minted one in constant time.
 * Both sides must be exactly {@link PAIRING_CODE_LENGTH} digits; a shorter
 * submission fails the length check without reaching the comparison.
 * @param expected - the minted code.
 * @param provided - the wire submission.
 * @returns true when the strings are equal.
 */
export function pairingCodeMatches(expected: string, provided: string): boolean {
  if (!/^\d+$/.test(provided) || provided.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(expected), Buffer.from(provided))
}
