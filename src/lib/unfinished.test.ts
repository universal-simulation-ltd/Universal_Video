import { describe, expect, it } from 'vitest'
import { MAX_KEPT_BYTES, hasRoom } from './unfinished'

const MB = 1024 * 1024

describe('hasRoom', () => {
  it('keeps an ordinary edit', () => {
    expect(hasRoom(200 * MB, 10_000 * MB)).toBe(true)
    expect(hasRoom(200 * MB, null)).toBe(true)
  })
  it('never keeps more than the limit, however much room there is', () => {
    expect(hasRoom(MAX_KEPT_BYTES, null)).toBe(true)
    expect(hasRoom(MAX_KEPT_BYTES + 1, null)).toBe(false)
  })
  it('never takes more than half of what is left', () => {
    expect(hasRoom(100 * MB, 200 * MB)).toBe(true)
    expect(hasRoom(101 * MB, 200 * MB)).toBe(false)
  })
})
