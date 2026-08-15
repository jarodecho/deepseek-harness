/** Browser-safe RFC 4122 UUID minting shared by client wire correlation and draft ids. */
import { describe, expect, it } from 'vitest'
import { randomUuid } from '../src/random-uuid.ts'

describe('randomUuid', () => {
  it('mints well-formed version 4 UUIDs on every origin', () => {
    for (let i = 0; i < 100; i += 1) {
      const id = randomUuid()
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    }
  })

  it('mints distinct values in one process', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => randomUuid()))
    expect(ids.size).toBe(1000)
  })
})
