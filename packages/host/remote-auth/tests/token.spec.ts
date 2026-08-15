/** Stateless token and pairing-code primitives behind the pairing gate. */
import { describe, expect, it } from 'vitest'
import { mintPairingCode, pairingCodeMatches, signToken, verifyToken } from '../src/token.ts'

const SECRET = 'test-secret-0123456789abcdef'

describe('session tokens', () => {
  it('verifies its own mint within the lifetime', () => {
    const token = signToken(SECRET, 1_000_000, 600)
    expect(verifyToken(SECRET, token, 1_000_000 + 599_999)).toBe(true)
  })

  it('rejects an expired token at the exact expiry instant', () => {
    const token = signToken(SECRET, 1_000_000, 600)
    expect(verifyToken(SECRET, token, 1_000_000 + 600_000)).toBe(false)
  })

  it('rejects a token signed by another secret', () => {
    const token = signToken(SECRET, 1_000_000, 600)
    expect(verifyToken('another-secret-0123456789abcdef', token, 1_000_100)).toBe(false)
  })

  it('rejects a tampered MAC', () => {
    const token = signToken(SECRET, 1_000_000, 600)
    const parts = token.split('.')
    const flipped = parts[2] === 'A' ? 'B' : 'A'
    expect(verifyToken(SECRET, `${parts[0]}.${parts[1]}.${flipped}`, 1_000_100)).toBe(false)
  })

  it('rejects a wrong-length MAC without comparing', () => {
    const token = signToken(SECRET, 1_000_000, 600)
    const parts = token.split('.')
    expect(verifyToken(SECRET, `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, 4)}`, 1_000_100)).toBe(false)
  })

  it('rejects malformed and non-numeric payloads', () => {
    expect(verifyToken(SECRET, 'not-a-token', 1_000_100)).toBe(false)
    expect(verifyToken(SECRET, 'v2.123.abc', 1_000_100)).toBe(false)
    expect(verifyToken(SECRET, 'v1..abc', 1_000_100)).toBe(false)
    expect(verifyToken(SECRET, 'v1.-5.abc', 1_000_100)).toBe(false)
    expect(verifyToken(SECRET, 'v1.1e3.abc', 1_000_100)).toBe(false)
    expect(verifyToken(SECRET, '', 1_000_100)).toBe(false)
  })
})

describe('pairing codes', () => {
  it('mints exactly six digits in range', () => {
    for (let i = 0; i < 200; i += 1) {
      const code = mintPairingCode()
      expect(code).toMatch(/^\d{6}$/)
      expect(Number(code)).toBeGreaterThanOrEqual(100_000)
      expect(Number(code)).toBeLessThanOrEqual(999_999)
    }
  })

  it('matches equal codes and rejects everything else', () => {
    expect(pairingCodeMatches('123456', '123456')).toBe(true)
    expect(pairingCodeMatches('123456', '123457')).toBe(false)
    expect(pairingCodeMatches('123456', '12345')).toBe(false)
    expect(pairingCodeMatches('123456', '1234567')).toBe(false)
    expect(pairingCodeMatches('123456', 'abc123')).toBe(false)
    expect(pairingCodeMatches('123456', '')).toBe(false)
  })
})
