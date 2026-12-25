import { describe, expect, it } from 'vitest'
import { defragment } from './defrag'

describe('defragment', () => {
  it('leaves a file that is not fragmented alone', async () => {
    const box = (type: string) => new Uint8Array([0, 0, 0, 8, ...[...type].map((c) => c.charCodeAt(0))])
    const file = new File([box('ftyp'), box('moov'), box('mdat')], 'a.mp4')
    expect(await defragment(file)).toBe(file)
  })

  it('leaves something that is not an MP4 alone', async () => {
    const file = new File(['not a video at all'], 'a.mp4')
    expect(await defragment(file)).toBe(file)
  })
})
