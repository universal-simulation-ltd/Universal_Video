/**
 * Turn a fragmented MP4 (`moof` + `mdat`) into the ordinary kind the rest of
 * this app reads. Browsers record fragmented MP4 (MediaRecorder, so anything
 * Universal Recorder saves), and `@unisim/media` only takes the `moov` + `mdat`
 * layout.
 *
 * Nothing is re-encoded and the frames are never loaded into memory: only the
 * headers are read, and the new file points at slices of the old one.
 */

interface Box { type: string; body: number; end: number }

interface Run { track: number; offset: number; size: number; samples: number; entry: number }

interface TrackSamples {
  durations: number[]
  sizes: number[]
  offsets: number[] // composition offsets
  sync: boolean[]
  /** Decode time reached, in the track's timescale. */
  clock: number
}

const NON_SYNC = 0x10000

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function fourcc(b: Uint8Array, at: number): string {
  return String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3])
}

/** The boxes directly inside `from`..`to`. */
function boxes(b: Uint8Array, from: number, to: number): (Box & { start: number })[] {
  const out: (Box & { start: number })[] = []
  const v = view(b)
  for (let at = from; at + 8 <= to; ) {
    let size = v.getUint32(at)
    let head = 8
    if (size === 1) {
      size = Number(v.getBigUint64(at + 8))
      head = 16
    } else if (size === 0) size = to - at
    if (size < head || at + size > to) break
    out.push({ type: fourcc(b, at + 4), start: at, body: at + head, end: at + size })
    at += size
  }
  return out
}

const child = (b: Uint8Array, parent: Box, type: string) => boxes(b, parent.body, parent.end).find((x) => x.type === type)

async function read(file: Blob, from: number, to: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(from, to).arrayBuffer())
}

async function topLevel(file: Blob): Promise<{ type: string; start: number; head: number; size: number }[]> {
  const out = []
  for (let at = 0; at + 8 <= file.size; ) {
    const h = await read(file, at, Math.min(at + 16, file.size))
    let size = view(h).getUint32(0)
    let head = 8
    if (size === 1 && h.length === 16) {
      size = Number(view(h).getBigUint64(8))
      head = 16
    } else if (size === 0) size = file.size - at
    if (size < head) break
    // A recording cut off mid-write ends in a short box: keep what is there.
    out.push({ type: fourcc(h, 4), start: at, head, size: Math.min(size, file.size - at) })
    at += size
  }
  return out
}

function makeBox(type: string, ...parts: Uint8Array[]): Uint8Array {
  const size = 8 + parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(size)
  view(out).setUint32(0, size)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  let at = 8
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** A full box of 32-bit words: version/flags, then the values. */
function words(type: string, values: number[], version = 0): Uint8Array {
  const body = new Uint8Array(4 + values.length * 4)
  const v = view(body)
  body[0] = version
  values.forEach((n, i) => v.setUint32(4 + i * 4, n >>> 0))
  return makeBox(type, body)
}

/** Run-length pairs, as `stts` and `ctts` want them. */
function runs(values: number[]): number[] {
  const out: number[] = []
  for (const n of values) {
    if (out.length && out[out.length - 1] === n) out[out.length - 2]++
    else out.push(1, n)
  }
  return out
}

/** A copy of a `mvhd`, `mdhd` or `tkhd` with its duration filled in. */
function withDuration(bytes: Uint8Array, box: Box & { start: number }, at: [v0: number, v1: number], duration: number): Uint8Array {
  const out = bytes.slice(box.start, box.end)
  const body = box.body - box.start
  if (out[body] === 1) view(out).setBigUint64(body + at[1], BigInt(Math.round(duration)))
  else view(out).setUint32(body + at[0], Math.round(duration))
  return out
}

const timescaleOf = (b: Uint8Array, box: Box) => view(b).getUint32(box.body + (b[box.body] === 1 ? 20 : 12))

/** The file itself when it isn't fragmented. */
export async function defragment(file: File): Promise<File> {
  const top = await topLevel(file)
  if (!top.some((t) => t.type === 'moof')) return file
  const moovAt = top.find((t) => t.type === 'moov')
  if (!moovAt) return file

  const moov = await read(file, moovAt.start, moovAt.start + moovAt.size)
  const root: Box = { type: 'moov', body: moovAt.head, end: moov.length }
  const inMoov = boxes(moov, root.body, root.end)

  const defaults = new Map<number, { entry: number; duration: number; size: number; flags: number }>()
  const mvex = inMoov.find((b) => b.type === 'mvex')
  for (const trex of mvex ? boxes(moov, mvex.body, mvex.end).filter((b) => b.type === 'trex') : []) {
    const v = view(moov)
    defaults.set(v.getUint32(trex.body + 4), {
      entry: v.getUint32(trex.body + 8),
      duration: v.getUint32(trex.body + 12),
      size: v.getUint32(trex.body + 16),
      flags: v.getUint32(trex.body + 20),
    })
  }

  const tracks = new Map<number, TrackSamples>()
  const order: Run[] = []

  for (const t of top) {
    if (t.type !== 'moof') continue
    const moof = await read(file, t.start, t.start + t.size)
    const v = view(moof)
    let previousEnd = t.start
    let first = true
    for (const traf of boxes(moof, t.head, moof.length).filter((b) => b.type === 'traf')) {
      const tfhd = child(moof, traf, 'tfhd')
      if (!tfhd) continue
      const tfFlags = v.getUint32(tfhd.body) & 0xffffff
      const id = v.getUint32(tfhd.body + 4)
      let at = tfhd.body + 8
      let base = tfFlags & 0x020000 || first ? t.start : previousEnd
      const d = { ...(defaults.get(id) ?? { entry: 1, duration: 0, size: 0, flags: 0 }) }
      if (tfFlags & 0x01) { base = Number(v.getBigUint64(at)); at += 8 }
      if (tfFlags & 0x02) { d.entry = v.getUint32(at); at += 4 }
      if (tfFlags & 0x08) { d.duration = v.getUint32(at); at += 4 }
      if (tfFlags & 0x10) { d.size = v.getUint32(at); at += 4 }
      if (tfFlags & 0x20) d.flags = v.getUint32(at)
      first = false

      let track = tracks.get(id)
      if (!track) tracks.set(id, (track = { durations: [], sizes: [], offsets: [], sync: [], clock: 0 }))

      // A gap (a paused recording, or a track that starts late) is held by the
      // sample before it, so sound and picture stay together.
      let gap = 0
      const tfdt = child(moof, traf, 'tfdt')
      if (tfdt) {
        const time = moof[tfdt.body] === 1 ? Number(v.getBigUint64(tfdt.body + 4)) : v.getUint32(tfdt.body + 4)
        if (time > track.clock) {
          gap = time - track.clock
          if (track.durations.length) {
            track.durations[track.durations.length - 1] += gap
            track.clock = time
            gap = 0
          }
        }
      }

      let cursor = base
      for (const trun of boxes(moof, traf.body, traf.end).filter((b) => b.type === 'trun')) {
        const flags = v.getUint32(trun.body) & 0xffffff
        const count = v.getUint32(trun.body + 4)
        let p = trun.body + 8
        if (flags & 0x001) { cursor = base + v.getInt32(p); p += 4 }
        let firstFlags: number | null = null
        if (flags & 0x004) { firstFlags = v.getUint32(p); p += 4 }
        const run: Run = { track: id, offset: cursor, size: 0, samples: 0, entry: d.entry }
        for (let i = 0; i < count; i++) {
          let duration = d.duration
          let size = d.size
          let sample = i === 0 && firstFlags !== null ? firstFlags : d.flags
          let cto = 0
          if (flags & 0x100) { duration = v.getUint32(p); p += 4 }
          if (flags & 0x200) { size = v.getUint32(p); p += 4 }
          if (flags & 0x400) { sample = v.getUint32(p); p += 4 }
          if (flags & 0x800) { cto = v.getInt32(p); p += 4 }
          if (cursor + size > file.size) break
          track.durations.push(duration + gap)
          track.clock += duration + gap
          gap = 0
          track.sizes.push(size)
          track.offsets.push(cto)
          track.sync.push(!(sample & NON_SYNC))
          run.size += size
          run.samples++
          cursor += size
        }
        if (run.samples) order.push(run)
      }
      previousEnd = cursor
    }
  }
  if (!order.length) return file

  const ftypAt = top.find((t) => t.type === 'ftyp')
  const ftyp = ftypAt ? await read(file, ftypAt.start, ftypAt.start + ftypAt.size) : new Uint8Array()
  const mvhd = inMoov.find((b) => b.type === 'mvhd')!
  const movieScale = timescaleOf(moov, mvhd)

  /** The new `moov`, with each track's chunks starting at `dataStart`. */
  const build = (dataStart: number): Uint8Array => {
    const chunks = new Map<number, { offset: number; samples: number; entry: number }[]>()
    let at = dataStart
    for (const run of order) {
      let list = chunks.get(run.track)
      if (!list) chunks.set(run.track, (list = []))
      list.push({ offset: at, samples: run.samples, entry: run.entry })
      at += run.size
    }

    let longest = 0
    const traks = inMoov.filter((b) => b.type === 'trak').flatMap((trak) => {
      const tkhd = child(moov, trak, 'tkhd') as Box & { start: number }
      const id = view(moov).getUint32(tkhd.body + (moov[tkhd.body] === 1 ? 20 : 12))
      const samples = tracks.get(id)
      const mdia = child(moov, trak, 'mdia')!
      const mdhd = child(moov, mdia, 'mdhd') as Box & { start: number }
      const minf = child(moov, mdia, 'minf')!
      const stbl = child(moov, minf, 'stbl')!
      const stsd = child(moov, stbl, 'stsd') as Box & { start: number }
      // A track that never got a frame is left out.
      if (!samples?.sizes.length) return []
      const duration = samples.clock
      const movieDuration = (duration / timescaleOf(moov, mdhd)) * movieScale
      longest = Math.max(longest, movieDuration)

      const list = chunks.get(id)!
      const stsc: number[] = []
      list.forEach((c, i) => {
        if (stsc.length && stsc[stsc.length - 2] === c.samples && stsc[stsc.length - 1] === c.entry) return
        stsc.push(i + 1, c.samples, c.entry)
      })
      const co64 = new Uint8Array(8 + list.length * 8)
      view(co64).setUint32(4, list.length)
      list.forEach((c, i) => view(co64).setBigUint64(8 + i * 8, BigInt(c.offset)))
      const tables = [
        moov.subarray(stsd.start, stsd.end),
        words('stts', [runs(samples.durations).length / 2, ...runs(samples.durations)]),
        words('stsc', [stsc.length / 3, ...stsc]),
        words('stsz', [0, samples.sizes.length, ...samples.sizes]),
        makeBox('co64', co64),
      ]
      if (samples.offsets.some((n) => n !== 0)) {
        const pairs = runs(samples.offsets)
        tables.push(words('ctts', [pairs.length / 2, ...pairs], samples.offsets.some((n) => n < 0) ? 1 : 0))
      }
      if (samples.sync.includes(false)) {
        const keys = samples.sync.flatMap((s, i) => (s ? [i + 1] : []))
        tables.push(words('stss', [keys.length, ...keys]))
      }

      const rebuild = (parent: Box, swap: Record<string, Uint8Array | null>) =>
        boxes(moov, parent.body, parent.end).flatMap((b) => {
          const next = b.type in swap ? swap[b.type] : moov.subarray(b.start, b.end)
          return next ? [next] : []
        })
      const newMinf = makeBox('minf', ...rebuild(minf, { stbl: makeBox('stbl', ...tables) }))
      const newMdia = makeBox('mdia', ...rebuild(mdia, { mdhd: withDuration(moov, mdhd, [16, 24], duration), minf: newMinf }))
      // An edit list written for an empty `moov` would cut the whole track.
      return [makeBox('trak', ...rebuild(trak, { tkhd: withDuration(moov, tkhd, [20, 28], movieDuration), mdia: newMdia, edts: null }))]
    })

    const others = inMoov
      .filter((b) => b.type !== 'trak' && b.type !== 'mvex' && b.type !== 'mvhd')
      .map((b) => moov.subarray(b.start, b.end))
    return makeBox('moov', withDuration(moov, mvhd, [16, 24], longest), ...traks, ...others)
  }

  const dataSize = order.reduce((n, r) => n + r.size, 0)
  const mdatHead = new Uint8Array(16)
  view(mdatHead).setUint32(0, 1)
  mdatHead.set([0x6d, 0x64, 0x61, 0x74], 4) // "mdat"
  view(mdatHead).setBigUint64(8, BigInt(16 + dataSize))
  // The offsets are 64-bit, so the header's size doesn't change with them.
  const headerSize = ftyp.length + build(0).length + mdatHead.length
  return new File(
    [
      ftyp as BlobPart,
      build(headerSize) as BlobPart,
      mdatHead,
      ...order.map((r) => file.slice(r.offset, r.offset + r.size)),
    ],
    file.name,
    { type: file.type || 'video/mp4', lastModified: file.lastModified },
  )
}
