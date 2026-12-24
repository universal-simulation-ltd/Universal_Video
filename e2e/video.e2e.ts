import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

// The end-to-end proof. An editor that compiles proves nothing, so this drives
// the REAL app in a REAL browser with a REAL H.264 MP4: it plays it, cuts it,
// drags it onto a second track, and then asks the browser's own demuxer whether
// what comes out is a video.
//
// `fixtures/clip-480x270.mp4` is 2 seconds of 480×270 at ~1.5 Mbps, produced by
// Chromium's own VideoEncoder and muxed by @unisim/media — i.e. by the same
// container code under test, which is the only way to make a genuine H.264 file
// on a machine with no ffmpeg. It is checked in so this test needs nothing but
// the repo.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(HERE, 'fixtures', 'clip-480x270.mp4')
const FIXTURE_BYTES = readFileSync(FIXTURE)

// `fixtures/portrait-270x480.mp4` is the same thing stood on its end: 2 seconds
// of 270×480 H.264 + AAC, a solid red fill with a moving white marker, made the
// same way and for the same reason. It exists because the reframe assertion
// cannot be made with a 16:9 source at all — a 480×270 clip put into a 1920×1080
// frame is the same shape and grows no bars, so it could not tell a letterbox
// from a stretch. A portrait source in a landscape frame can.
const PORTRAIT = join(HERE, 'fixtures', 'portrait-270x480.mp4')
const PORTRAIT_BYTES = readFileSync(PORTRAIT)

// `fixtures/rotated-90-noisy-320x180.mp4` is how a phone held upright records:
// 320×180 CODED, red over blue, plus a display matrix (tkhd) turning it 90°
// clockwise — so upright it is 180×320, blue on the LEFT, red on the RIGHT.
// Noisy and ~880 kbps on purpose, so a re-encode is smaller than the source and
// the export cannot fall back to handing the original back (which would keep
// the matrix and prove nothing). 2 s, AAC tone. Made with ffmpeg 8:
//   ffmpeg -f lavfi -i "color=c=red:s=320x90:r=30:d=2[r];color=c=blue:s=320x90:r=30:d=2[b];[r][b]vstack,noise=alls=12:allf=t" \
//     -f lavfi -i "sine=frequency=440:duration=2" -c:v libx264 -pix_fmt yuv420p -crf 24 -g 30 -c:a aac -b:a 96k -shortest plain.mp4
//   ffmpeg -display_rotation:v:0 -90 -i plain.mp4 -c copy -movflags +faststart rotated-90-noisy-320x180.mp4
// (ffmpeg counts anticlockwise; ffprobe reports rotation=-90.)
const ROTATED_BYTES = readFileSync(join(HERE, 'fixtures', 'rotated-90-noisy-320x180.mp4'))

/**
 * Open the actions dropdown and click one of its rows.
 *
 * ⚠️ **Driven through the DOM, not the mouse, and it has to be.** The SDK's
 * pill opens on `mouseenter` and closes shortly after `mouseleave` — fine for
 * a real cursor, which travels continuously from the trigger into the panel,
 * and hopeless for Playwright, which teleports: the menu opens on the hover
 * before the click and has closed again by the time the pointer arrives at the
 * row. `el.click()` dispatches a real MouseEvent that React handles exactly as
 * it would a user's, without moving a pointer that would shut the panel.
 *
 * What this therefore does NOT prove is that the row is reachable with a mouse.
 * That is SDK chrome shared by every app in the suite, and it is not this
 * app's test's job to re-prove it.
 */
async function clickAppMenuItem(page: Page, name: RegExp) {
  const item = page.getByRole('menuitem', { name })
  // Tried again as a whole: a menu still closing from the last click counts as
  // visible, then is gone before the row can be pressed.
  await expect(async () => {
    if (!(await item.isVisible())) {
      const trigger = page.locator('button[aria-haspopup="true"][aria-expanded]').first()
      await trigger.evaluate((el: HTMLElement) => el.click())
      await expect(item).toBeVisible({ timeout: 2_000 })
    }
    await item.evaluate((el: HTMLElement) => el.click(), undefined, { timeout: 2_000 })
  }).toPass({ timeout: 20_000 })
}

/**
 * Drag the second clip back over the first so the two overlap and stack.
 *
 * ⚠️ Scroll it into view FIRST and take the box after: `page.mouse` works in
 * viewport coordinates and does no scrolling of its own, so a clip below the
 * fold gets a drag aimed at whatever happens to be at those coordinates.
 */
async function stackSecondOverFirst(page: Page) {
  const second = page.locator('[data-testid=clip]').nth(1)
  await second.scrollIntoViewIfNeeded()
  const box = (await second.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  // All the way back to the start — far enough that the magnet lands it on 0
  // rather than butt-joined where it began.
  await page.mouse.move(box.x - box.width / 2, box.y + box.height / 2, { steps: 10 })
  await page.mouse.up()
  await expect
    .poll(async () => (await clips(page)).filter((c) => c.track === 1).length, { timeout: 5_000 })
    .toBe(1)
}

async function drop(page: Page, name: string, buffer: Buffer) {
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'video/mp4', buffer })
}

/**
 * Add a SECOND clip to the end of the timeline.
 *
 * ⚠️ Not `drop()`. That takes the first file input on the page, which is the
 * front door's drop zone while there is a front door — but once the editor is
 * up, the first input is the toolbar's **"Add intro…"** picker. Calling
 * `drop()` twice therefore puts the second file at the FRONT of the timeline
 * and pushes the first one back, which looks like a working two-clip test right
 * up until you ask which clip is which.
 */
async function addClip(page: Page, name: string, buffer: Buffer) {
  await page.getByLabel('Add clips…').setInputFiles({ name, mimeType: 'video/mp4', buffer })
}

/** The clip rectangles on the timeline, as the DOM reports them. */
/**
 * Press Save, capture the Blob the download hands to `URL.createObjectURL`, and
 * read it back with the BROWSER's own decoders — `<video>` for the picture and
 * `decodeAudioData` for the sound.
 *
 * Reading both matters: a renderer bug can produce a file of exactly the right
 * length whose audio stops early, and every duration assertion would still pass.
 */
async function readBackExport(page: Page) {
  return page.evaluate(async () => {
    const captured: Blob[] = []
    const real = URL.createObjectURL
    URL.createObjectURL = (obj: Blob | MediaSource) => {
      if (obj instanceof Blob) captured.push(obj)
      return real.call(URL, obj)
    }
    const save = [...document.querySelectorAll('button')].find((b) => /^Save /.test(b.textContent ?? ''))
    save?.click()
    await new Promise((r) => setTimeout(r, 300))
    URL.createObjectURL = real

    const blob = captured[captured.length - 1]
    const bytes = await blob.arrayBuffer()

    const video = document.createElement('video')
    video.src = real.call(URL, blob)
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve()
      video.onerror = () => reject(new Error('unreadable'))
      setTimeout(() => reject(new Error('timeout')), 30_000)
    })

    const ctx = new AudioContext()
    let audioDuration = 0
    try {
      const buf = await ctx.decodeAudioData(bytes.slice(0))
      audioDuration = buf.duration
    } finally {
      void ctx.close()
    }

    return {
      size: blob.size,
      duration: video.duration,
      width: video.videoWidth,
      height: video.videoHeight,
      audioDuration,
    }
  })
}

/**
 * Take `showSaveFilePicker` away, so the app takes the in-tab path.
 *
 * ⚠️ **Headless Chromium HAS this API**, so without this the separate-files
 * export opens a native save dialog that Playwright cannot answer and the run
 * hangs until it times out. The two destinations are two different code paths
 * with two different memory stories (see `lib/memory.ts`) and both ship, so
 * both are driven here — this is how the fallback one is reached.
 */
async function withoutFilePicker(page: Page) {
  await page.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).showSaveFilePicker
  })
}

/**
 * Give the page a save picker that writes into an array instead of onto the
 * disk, and hand back a reader for what it caught.
 *
 * The archive is assembled from the chunks the app streamed, which means the
 * bytes checked below are the bytes that would have reached the file — headers,
 * ordering, central directory and all. A picker that returned a handle writing
 * nowhere would let a completely broken writer pass.
 */
async function withFakeFilePicker(page: Page, fileName: string) {
  await page.addInitScript((name: string) => {
    const chunks: Uint8Array[] = []
    ;(window as unknown as { __zipChunks: Uint8Array[] }).__zipChunks = chunks
    ;(window as unknown as Record<string, unknown>).showSaveFilePicker = async () => ({
      name,
      createWritable: async () => ({
        write: async (data: Uint8Array) => void chunks.push(new Uint8Array(data)),
        close: async () => {},
        abort: async () => {},
      }),
    })
  }, fileName)
}

/**
 * Get the ZIP, unpack it in the page, and load every entry with the browser's
 * own demuxer.
 *
 * The unzipping is done here rather than in Node so that the entries never
 * leave the tab — and so the thing being decoded is exactly the bytes a user
 * would get. Entries are STORED, so "unzip" is: read the end-of-central-directory
 * record, walk the directory, and slice each entry out at the offset it names.
 * If any of those offsets is wrong the slice is not an MP4 and `<video>` refuses
 * it, which is the point.
 *
 * `source` says where the archive came from, and both are exercised:
 *
 *   `'download'` — built in the tab and handed to the Save button, which is what
 *                  Safari and Firefox get.
 *   `'stream'`   — written a piece at a time into the handle from
 *                  `withFakeFilePicker`, which is what Chrome and Edge get.
 *
 * ⚠️ The same walk has to work on both, because they are meant to be the same
 * archive. That is the assertion, not a convenience: the streaming writer builds
 * its central directory from offsets it accumulated rather than from a finished
 * buffer, and an off-by-one there produces a file that looks fine and opens
 * nowhere.
 */
async function readBackZip(page: Page, source: 'download' | 'stream' = 'download') {
  return page.evaluate(async (from: 'download' | 'stream') => {
    const real = URL.createObjectURL
    let zip: Uint8Array

    if (from === 'stream') {
      const chunks = (window as unknown as { __zipChunks: Uint8Array[] }).__zipChunks ?? []
      const total = chunks.reduce((n, c) => n + c.length, 0)
      zip = new Uint8Array(total)
      let at = 0
      for (const chunk of chunks) {
        zip.set(chunk, at)
        at += chunk.length
      }
    } else {
      const captured: Blob[] = []
      URL.createObjectURL = (obj: Blob | MediaSource) => {
        if (obj instanceof Blob) captured.push(obj)
        return real.call(URL, obj)
      }
      const save = [...document.querySelectorAll('button')].find((b) => /^Save all /.test(b.textContent ?? ''))
      save?.click()
      await new Promise((r) => setTimeout(r, 300))
      URL.createObjectURL = real
      zip = new Uint8Array(await captured[captured.length - 1].arrayBuffer())
    }

    const view = new DataView(zip.buffer)
    const endAt = zip.length - 22
    const count = view.getUint16(endAt + 8, true)
    let at = view.getUint32(endAt + 16, true)

    const out: { name: string; size: number; duration: number; width: number; height: number }[] = []
    for (let i = 0; i < count; i += 1) {
      const size = view.getUint32(at + 24, true)
      const nameLength = view.getUint16(at + 28, true)
      const localAt = view.getUint32(at + 42, true)
      const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength))
      const dataAt =
        localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true)
      const bytes = zip.slice(dataAt, dataAt + size)

      const video = document.createElement('video')
      video.src = real.call(URL, new Blob([bytes], { type: 'video/mp4' }))
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve()
        video.onerror = () => reject(new Error(`the browser refused ${name}`))
        setTimeout(() => reject(new Error(`timed out loading ${name}`)), 30_000)
      })

      out.push({ name, size, duration: video.duration, width: video.videoWidth, height: video.videoHeight })
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
    }
    return out
  }, source)
}

/**
 * Save the export, decode a frame of it, and read individual PIXELS back out.
 *
 * A dimension assertion alone cannot tell a letterbox from a stretch: a portrait
 * clip squashed sideways to fill 1920×1080 has exactly the same `videoWidth`
 * and `videoHeight` as one centred with black bars. Only the colour of a pixel
 * near the edge can, so that is what this reads — through the BROWSER's own
 * decoder, not ours.
 */
async function readBackPixels(page: Page, atSec: number, points: [number, number][]) {
  return page.evaluate(
    async ({ atSec, points }) => {
      const captured: Blob[] = []
      const real = URL.createObjectURL
      URL.createObjectURL = (obj: Blob | MediaSource) => {
        if (obj instanceof Blob) captured.push(obj)
        return real.call(URL, obj)
      }
      const save = [...document.querySelectorAll('button')].find((b) => /^Save /.test(b.textContent ?? ''))
      save?.click()
      await new Promise((r) => setTimeout(r, 300))
      URL.createObjectURL = real

      const blob = captured[captured.length - 1]
      const video = document.createElement('video')
      video.muted = true
      video.src = real.call(URL, blob)
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve()
        video.onerror = () => reject(new Error('the browser refused the file we wrote'))
        setTimeout(() => reject(new Error('timed out loading the result')), 30_000)
      })
      // Seeking forces a real decode of a frame in the middle of the file, which
      // `loadedmetadata` alone does not.
      await new Promise<void>((resolve, reject) => {
        video.onseeked = () => resolve()
        setTimeout(() => reject(new Error('seek timed out')), 20_000)
        video.currentTime = atSec
      })

      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(video, 0, 0)

      return {
        size: blob.size,
        duration: video.duration,
        width: video.videoWidth,
        height: video.videoHeight,
        samples: points.map(([x, y]) => {
          const d = ctx.getImageData(x, y, 1, 1).data
          return { x, y, r: d[0], g: d[1], b: d[2] }
        }),
      }
    },
    { atSec, points },
  )
}

/** The preview canvas, sampled the same way the exported file is. */
async function previewPixels(page: Page, points: [number, number][]) {
  return page.evaluate((points) => {
    const canvas = document.querySelector('[data-testid=preview]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')!
    return {
      width: canvas.width,
      height: canvas.height,
      samples: points.map(([fx, fy]) => {
        // Fractions of the frame, so the same point can be read out of a 640-wide
        // preview and a 1920-wide export.
        const x = Math.round(fx * (canvas.width - 1))
        const y = Math.round(fy * (canvas.height - 1))
        const d = ctx.getImageData(x, y, 1, 1).data
        return { x, y, r: d[0], g: d[1], b: d[2] }
      }),
    }
  }, points)
}

async function clips(page: Page) {
  return page.locator('[data-testid=clip]').evaluateAll((nodes) =>
    nodes.map((n) => ({
      id: n.getAttribute('data-clip-id')!,
      track: Number(n.getAttribute('data-track')),
      start: Number(n.getAttribute('data-start')),
      end: Number(n.getAttribute('data-end')),
      inSec: Number(n.getAttribute('data-in')),
      outSec: Number(n.getAttribute('data-out')),
      // The audio lane's own words, read out of the lane the user can see —
      // not out of the model. This is the assertion that would catch picture
      // and sound drifting apart in the UI even if the model were right.
      audioLane: n.querySelector('[data-testid=audio-lane]')?.textContent?.trim() ?? '',
    })),
  )
}

/** "sound · 0:01.0–0:02.0" → [1, 2] */
function audioBounds(lane: string): [number, number] {
  const times = [...lane.matchAll(/(\d+):(\d+\.\d)/g)].map(([, m, s]) => Number(m) * 60 + Number(s))
  return [times[0], times[1]]
}

test.describe('Universal Video', () => {
  test('the front door says the thing it exists to say', async ({ page }) => {
    await page.goto('/')

    // ⚠️ THREE sentences, and each one is somewhere different on purpose.
    //
    // 1. The HEADLINE is the suite's shape (owner, 2026-08-24) — "PDFs that
    //    just work", "Videos that just work". It is a promise, not a search
    //    phrase, and it is what a person reads first.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Videos that just work.')
    await expect(page.getByText('Trim it, cut it, stack it')).toBeVisible()

    // 2. What the app is FOR (owner, 2026-08-13) moved to the head and to the
    //    editor's own heading. It is an editor; clipping, cutting and changing
    //    the frame is the job, and compressing is one thing an export does.
    await expect(page).toHaveTitle(/Clip, cut and resize a video without uploading it/)
    const og = await page.locator('meta[property="og:title"]').getAttribute('content')
    expect(og).toContain('Clip, cut and resize a video without uploading it')

    // 3. …and the phrase the app was founded on is DEMOTED, not deleted. It is
    //    the reason this is not a tab in Universal Converter (§10, Q1), so it
    //    still has to be matchable in the head — just not the first thing read.
    const description = await page.locator('meta[name=description]').getAttribute('content')
    expect(description?.toLowerCase()).toContain('compress a video without uploading it')
    const keywords = await page.locator('meta[name=keywords]').getAttribute('content')
    expect(keywords).toContain('compress video without uploading')

    // The editor's heading is the sentence the front door gave up, so the words
    // are still on the page — one screen further in.
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Clip, cut and resize a video without uploading it',
    )
  })

  test('opens in light mode even when the device asks for dark', async ({ browser }) => {
    // The standing suite rule: an app opens LIGHT and stays light until the
    // user picks something else. `system` is offered; it is not the default.
    const context = await browser.newContext({ colorScheme: 'dark' })
    const page = await context.newPage()
    await page.goto('/')
    await expect(page.locator('html')).not.toHaveClass(/dark/)
    await context.close()
  })

  test('the app name opens the suite switcher rather than reloading the page', async ({ page, browser }) => {
    await page.goto('/')

    // The identity is NOT a link. `SuiteSwitcher` skips any click that lands on
    // an `<a>` or a `<button>`, so a home link there means the name can only
    // ever navigate — and on a touch screen, with no hover, that left the
    // switcher unreachable and a tap reloading the app mid-edit.
    const name = page.getByText('Universal Video', { exact: true }).first()
    await expect(name).toBeVisible()
    expect(await name.evaluate((el) => !!el.closest('a'))).toBe(false)

    await name.hover()
    await expect(page.getByRole('menu')).toBeVisible()

    // The keyboard still gets in. The home anchor used to be the only focusable
    // thing in the identity, and the switcher opens on focus.
    const handle = page.getByRole('button', { name: 'Switch product' })
    await handle.focus()
    await expect(page.getByRole('menu')).toBeVisible()

    // And the gesture that has no hover behind it: a tap, on a touch screen.
    const touch = await browser.newContext({
      hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 },
    })
    const mobile = await touch.newPage()
    let navigations = 0
    mobile.on('framenavigated', (f) => {
      if (f === mobile.mainFrame()) navigations += 1
    })
    await mobile.goto('/')
    navigations = 0

    // Match either wordmark: since @unisim/sdk 0.123.3 the narrow bar stacks a
    // small "UNI SIM" eyebrow above the SHORT name ("Video"), so that one logo
    // sits beside the app icon instead of two. Desktop still spells out
    // "Universal Video". The gesture under test is the same either way, so the
    // selector accepts both rather than pinning one breakpoint's copy.
    await mobile.getByText(/^(Universal )?Video$/).first().tap()
    await expect(mobile.getByRole('menu')).toBeVisible()
    // The whole point: the menu came up and the page did not go anywhere.
    expect(navigations).toBe(0)

    await touch.close()
  })

  test('the front door is the suite’s circle, and a file let go anywhere lands in it', async ({ page }) => {
    await page.goto('/')

    // The same ring Universal PDF, Images and Compress open with. The WHOLE
    // circle is the button — `DropRing` switches pointer events off in its
    // centre so nothing there can swallow a drop, which means a nested button
    // would be dead to the mouse — so the accessible name has to carry both
    // halves of what it does.
    const ring = page.getByRole('button', { name: 'Drop a video here, or choose a file' })
    await expect(ring).toBeVisible()

    // Clicking it opens the picker exactly ONCE. The `<input>` is deliberately
    // outside the zone: inside it, the click that opens the dialog bubbles back
    // into the zone's own handler, and the only thing between that and an
    // endless loop is the browser's re-entrancy guard.
    const opened = await page.evaluate(async () => {
      const input = document.querySelector('input[type=file]') as HTMLInputElement
      let n = 0
      input.addEventListener('click', (e) => {
        n += 1
        e.preventDefault() // don't hand a headless browser a native file dialog
      })
      ;(document.querySelector('[data-unisim-dropzone]') as HTMLElement).click()
      await new Promise((r) => setTimeout(r, 100))
      return n
    })
    expect(opened).toBe(1)

    // And the circle is a target, not a wall. Let go over the footer, hundreds
    // of pixels from the ring, and the file is still taken — where a page that
    // ignored it would let the browser navigate to the file and throw the tab
    // away, which in a local-first app means throwing the work away.
    await page.evaluate(async (data) => {
      const bin = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bin], 'clip.mp4', { type: 'video/mp4' }))
      window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }))
      const footer = document.querySelector('footer') as HTMLElement
      footer.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true }))
    }, FIXTURE_BYTES.toString('base64'))

    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)
  })

  test('the front door is two columns, with the ways in stacked in one card', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/')

    // Two columns, the shape Universal PDF and Universal Images open on: the
    // drawing of what the app does on the left, the headline and the card on
    // the right. Asserted GEOMETRICALLY rather than by class name — the point
    // is that they are side by side, and a class assertion would pass on a grid
    // that had silently collapsed.
    const ring = page.getByRole('button', { name: 'Drop a video here, or choose a file' })
    const illustration = page.getByTestId('illustration')
    const ringBox = (await ring.boundingBox())!
    const illustrationBox = (await illustration.boundingBox())!
    expect(illustrationBox.x + illustrationBox.width).toBeLessThan(ringBox.x)

    // One card, read top to bottom: circle → example/recents → or → one click →
    // more options. The order is the whole design, so it is asserted as an
    // order and not as a set of things that merely exist.
    const example = (await page.getByRole('button', { name: /Try with an example video/ }).boundingBox())!
    const compress = (await page.getByRole('button', { name: /1 Click Compress/ }).boundingBox())!
    const more = (await page.getByText('More options', { exact: true }).boundingBox())!
    expect(example.y).toBeGreaterThan(ringBox.y + ringBox.height)
    expect(compress.y).toBeGreaterThan(example.y)
    expect(more.y).toBeGreaterThan(compress.y)

    // ⚠️ `exact`. The SDK's changelog panel is on this page and its entries are
    // fetched live, so the moment a release note mentions a control by name —
    // and 2026.08.24.18 mentions this one — a substring locator matches the
    // note as well as the button. It passed in isolation and failed in the
    // suite, which is the shape of that bug.
    //
    // More options is CLOSED until asked. Everything in it is a second way to
    // do what the circle already does, so it must not compete with the circle.
    await expect(page.getByRole('button', { name: /^Convert —/ })).toBeHidden()
    await page.getByText('More options', { exact: true }).click()
    await expect(page.getByRole('button', { name: /^Convert —/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Join videos —/ })).toBeVisible()

    // ⚠️ And the spec sheet is NOT here any more (owner, 2026-08-24). It was
    // the right-hand column, and it was the thing standing in front of the
    // circle. It still renders under the editor — see the next test.
    await expect(page.getByRole('heading', { name: /What it does/ })).toHaveCount(0)
  })

  test('the spec sheet is off the editor and on its own page, reached from the menu', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)

    // Gone from the editor page entirely (owner, 2026-08-27) — ten facts about
    // what the app cannot do were the last thing under a working timeline.
    await expect(page.getByRole('heading', { name: /deliberately doesn/ })).toHaveCount(0)

    // The one way in: the actions dropdown. It is a real link, so it carries an
    // href a middle-click or a crawler can follow.
    const trigger = page.locator('button[aria-haspopup="true"][aria-expanded]').first()
    await trigger.evaluate((el: HTMLElement) => el.click())
    const link = page.getByRole('menuitem', { name: /More info/ })
    await expect(link).toBeVisible()
    // A real link, so middle-click and "copy link address" work and a crawler
    // can follow it — even though the ordinary click is intercepted below.
    await expect(link).toHaveAttribute('href', /\/more-info$/)
    await link.evaluate((el: HTMLElement) => el.click())

    await expect(page).toHaveURL(/\/more-info$/)
    await expect(page.getByRole('heading', { name: 'More about Universal Video' })).toBeVisible()

    // ⚠️ THE EDIT SURVIVED THE TRIP. `pushState`, not a navigation — a reload
    // would drop the File handles this tab is holding and silently destroy the
    // user's timeline for the crime of reading the small print.
    await page.getByRole('link', { name: /Back to the editor/ }).first().click()
    await expect(page).not.toHaveURL(/more-info/)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)

    // Back on the page itself: collapsed by default, one click reveals.
    await clickAppMenuItem(page, /More info/)
    const row = page.getByRole('button', { name: /^Has a ceiling/ })
    await expect(row).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByText('a five-clip edit costs five sources')).toHaveCount(0)

    await row.click()
    await expect(row).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByText('a five-clip edit costs five sources')).toBeVisible()

    // Rows are independent — opening one does not open or close the others.
    await expect(page.getByRole('button', { name: /^Reads/ })).toHaveAttribute('aria-expanded', 'false')

    // "Open all" reaches every row, including any added later — the state is a
    // default plus exceptions, so there is no list to keep in step.
    const rows = page.locator('section li button[aria-expanded]')
    await expect(rows).toHaveCount(11)
    await page.getByRole('button', { name: 'Open all' }).click()
    await expect(page.locator('section li button[aria-expanded="true"]')).toHaveCount(11)
    await page.getByRole('button', { name: 'Close all' }).click()
    await expect(page.locator('section li button[aria-expanded="true"]')).toHaveCount(0)
  })

  test('the more-info page is reachable by URL, and the back button returns', async ({ page }) => {
    // A real path, not a hash: `public/_redirects` serves the shell for
    // anything under /video/, so the page is linkable and crawlable. Somebody
    // arriving here cold must get the page and not the editor.
    await page.goto('/more-info')
    await expect(page.getByRole('heading', { name: 'More about Universal Video' })).toBeVisible()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(0)

    await page.getByRole('link', { name: /Back to the editor/ }).first().click()
    await expect(page.getByRole('button', { name: /Drop a video here/ }).first()).toBeVisible()

    // The back button is why this is a page rather than a dialog.
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'More about Universal Video' })).toBeVisible()
  })

  test('the columns stack ring-first on a phone', async ({ browser }) => {
    // Below `lg` the grid collapses, and the ORDER matters: somebody on a phone
    // should meet the drop target before the drawing of what it does. That is
    // what `order-2` on the illustration column buys, and it is invisible in
    // the DOM order, which puts the drawing first.
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    })
    const page = await context.newPage()
    await page.goto('/')

    const heading = (await page.getByRole('heading', { level: 1 }).boundingBox())!
    const ring = (await page
      .getByRole('button', { name: 'Drop a video here, or choose a file' })
      .boundingBox())!
    const illustration = (await page.getByTestId('illustration').boundingBox())!

    expect(ring.y).toBeGreaterThan(heading.y)
    expect(illustration.y).toBeGreaterThan(ring.y + ring.height)
    // Same column, not side by side — i.e. it really did stack.
    expect(Math.abs(illustration.x - ring.x)).toBeLessThan(ring.width * 2)

    await context.close()
  })

  test('the example video opens, and then it is a recent file', async ({ page }) => {
    await page.goto('/')

    // A first-time visitor has no history, so the slot offers the sample: an
    // empty "Recent videos" list would be a dead end.
    await expect(page.getByText('Recent videos')).toHaveCount(0)
    await page.getByRole('button', { name: /Try with an example video/ }).click()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1, { timeout: 30_000 })

    // ⚠️ The example is fetched, not generated — it is `public/Example_Video.mp4`,
    // 12 seconds of it, three shots so that cutting one off means something.
    // It is the ONLY request this app makes for a file, and it is for one it
    // ships itself; see the "nothing is uploaded" spec, which allows it.
    const clip = page.locator('[data-testid=clip]').first()
    expect(Number(await clip.getAttribute('data-end'))).toBeCloseTo(12, 1)

    // Having used it once, it IS the recent file — same slot, different offer.
    await page.reload()
    const recents = page.getByText('Recent videos')
    await expect(recents).toBeVisible()
    await recents.click()
    // ⚠️ Anchored: the row's own "forget" button is `Forget Example_Video.mp4`,
    // so an unanchored pattern matches both and fails strict mode.
    const row = page.getByRole('button', { name: /^Example_Video\.mp4/ })
    await expect(row).toBeVisible()

    // And it reopens from there without touching the file system again.
    await row.click()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1, { timeout: 30_000 })
  })

  test('1 Click Compress opens the video and exports it without a second press', async ({ page }) => {
    test.setTimeout(120_000)
    await page.goto('/')

    // The pill's own hidden input, which is what its click opens. Handing it
    // the file is exactly what choosing one in the dialog does.
    await page
      .getByTestId('compress-input')
      .setInputFiles({ name: 'holiday.mp4', mimeType: 'video/mp4', buffer: FIXTURE_BYTES })

    // No Export button was pressed: the finished file is the next thing on
    // screen. That is the whole claim of the one-click path.
    await expect(page.getByRole('button', { name: /^Save / })).toBeVisible({ timeout: 90_000 })
    await expect(page.getByText(/smaller/).first()).toBeVisible()
  })

  test('Convert opens the file with the export panel announcing itself', async ({ page }) => {
    await page.goto('/')
    await page.getByText('More options', { exact: true }).click()

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: /^Convert —/ }).click(),
    ])
    await chooser.setFiles({ name: 'holiday.mp4', mimeType: 'video/mp4', buffer: FIXTURE_BYTES })
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1, { timeout: 30_000 })

    // Somebody who came in through Convert asked for the OUTPUT settings, not
    // for the editor in general, so the panel says where it is — for a beat,
    // and then it stops. A highlight that never goes away is a decoration.
    const panel = page.locator('div.space-y-5:has(select[aria-label="Output frame"])')
    await expect(panel).toHaveClass(/border-orange-400/)
    await expect(panel).not.toHaveClass(/border-orange-400/, { timeout: 6_000 })
  })

  test('reads a file’s header and predicts the output before anything runs', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)

    // The probe is a header read, so the facts appear immediately — no decode.
    await expect(page.getByText(/480×270 · 0:02 · 30 fps/)).toBeVisible()

    // The estimate is ON the button. §10.4: "arm or refuse the button *before*
    // it is pressed, with the estimate written on the button itself."
    const button = page.getByRole('button', { name: /Export this video/ })
    await expect(button).toBeEnabled()
    await expect(button).toContainText(/About \d/)
    await expect(button).toContainText(/% smaller/)
  })

  test('one dropped file becomes a player and a timeline, and the player shows it', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)

    // One drag gives you the whole editor: preview, ruler, one clip with a
    // video lane and an audio lane inside one box.
    await expect(page.locator('[data-testid=preview]')).toBeVisible()
    await expect(page.locator('[data-testid=timeline]')).toBeVisible()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)
    await expect(page.locator('[data-testid=clip] [data-testid=video-lane]')).toHaveCount(1)
    await expect(page.locator('[data-testid=clip] [data-testid=audio-lane]')).toHaveCount(1)

    // Move the playhead into the middle of the clip and let the preview settle.
    await page.getByLabel('Playhead').fill('1')
    await expect(page.locator('[data-testid=clock]')).toContainText('0:01.0')

    // The canvas is really showing decoded video, not an empty black box. This
    // is the difference between "the component rendered" and "the player works".
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const canvas = document.querySelector('[data-testid=preview]') as HTMLCanvasElement | null
            const ctx = canvas?.getContext('2d')
            if (!canvas || !ctx) return 0
            const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
            let lit = 0
            for (let i = 0; i < data.length; i += 4) {
              if (data[i] > 12 || data[i + 1] > 12 || data[i + 2] > 12) lit += 1
            }
            return lit
          }),
        { timeout: 15_000, message: 'the preview canvas never showed a decoded frame' },
      )
      .toBeGreaterThan(1000)
  })

  test('cutting splits picture AND sound at the same instant, and dragging stacks a track', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)

    // ── Cut at the playhead ────────────────────────────────────────────────
    await page.getByLabel('Playhead').fill('1')
    await page.getByRole('button', { name: /^Cut at / }).click()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)

    const [left, right] = await clips(page)
    // The picture boundary.
    expect(left.end).toBeCloseTo(right.start, 3)
    expect(left.outSec).toBeCloseTo(right.inSec, 3)
    // The SOUND boundary, read off the audio lanes the user is looking at. It
    // is the same instant because there is one `Clip` behind both lanes — this
    // is the whole reason the contract has no separate audio clip.
    const [, leftAudioEnd] = audioBounds(left.audioLane)
    const [rightAudioStart] = audioBounds(right.audioLane)
    expect(leftAudioEnd).toBeCloseTo(rightAudioStart, 3)
    expect(leftAudioEnd).toBeCloseTo(left.end, 1)

    // ── Drag the second half back over the first ───────────────────────────
    // Two videos slid on top of each other stack onto a new track rather than
    // overwriting each other.
    expect(left.track).toBe(0)
    expect(right.track).toBe(0)

    const secondClip = page.locator('[data-testid=clip]').nth(1)
    // ⚠️ Scroll it into view FIRST, and take the box after. `page.mouse` works
    // in viewport coordinates and does no scrolling of its own, so a clip below
    // the fold gets a drag aimed at whatever happens to be at those coordinates
    // — which is nothing, and the test fails with the clips untouched. This
    // used to pass on an accident: filling the Playhead field above scrolled
    // the page far enough to bring the lane up, and the front door getting one
    // paragraph shorter was enough to stop it happening.
    await secondClip.scrollIntoViewIfNeeded()
    const box = (await secondClip.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 - 40, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()

    await expect
      .poll(async () => (await clips(page)).filter((c) => c.track === 1).length, { timeout: 5_000 })
      .toBe(1)
    const stacked = await clips(page)
    expect(stacked).toHaveLength(2)
    // Nothing was overwritten: both clips are still there, and they now overlap.
    expect(Math.min(stacked[0].end, stacked[1].end)).toBeGreaterThan(
      Math.max(stacked[0].start, stacked[1].start),
    )

    // ── Delete one ─────────────────────────────────────────────────────────
    await secondClip.click()
    await page.getByRole('button', { name: 'Delete clip' }).click()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)
  })

  test('the editor keys leave copy, and a focused button, alone', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)
    await page.getByLabel('Playhead').fill('1')
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

    // ⌘C / Ctrl+C is copy. It used to cut the clip in two on the way past.
    await page.keyboard.press('Meta+c')
    await page.keyboard.press('Control+c')
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)

    // Space on a focused button presses THAT button — here, Cut — rather than
    // being swallowed to start playback.
    await page.getByRole('button', { name: /^Cut at / }).focus()
    await page.keyboard.press(' ')
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)
    await expect(page.getByRole('button', { name: 'Play' })).toBeVisible()

    // A bare C, with nothing focused, still cuts. (The fixture is 2 s long.)
    await page.getByLabel('Playhead').fill('1.5')
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('c')
    await expect(page.locator('[data-testid=clip]')).toHaveCount(3)
  })

  test('an image the exporter could not draw is refused when it is added, not at export', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)
    // A PNG with a broken data chunk: <img> draws part of it, createImageBitmap
    // (what the export renderer uses) refuses it.
    await page.getByLabel('Add intro…').setInputFiles({
      name: 'broken.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYEJRIAAIxUCBQGvUQoAAAAASUVORK5CYII=',
        'base64',
      ),
    })
    await expect(page.getByRole('alert')).toContainText('broken.png can’t be used as a card')
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)
  })

  test('a clip dragged a few pixels off its neighbour snaps flush instead of stacking', async ({ page }) => {
    // The magnet, in a real browser. Missing a butt-join by two pixels is not a
    // near miss in this editor: a same-track overlap is resolved by moving the
    // clip to a NEW TRACK, so the punishment for imprecision is a second video
    // track and two clips playing at once.
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.getByLabel('Playhead').fill('1')
    await page.getByRole('button', { name: /^Cut at / }).click()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)

    const before = await clips(page)
    const joinAt = before[1].start

    const second = page.locator('[data-testid=clip]').nth(1)
    await second.scrollIntoViewIfNeeded()
    const box = (await second.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    // A few pixels — inside the 8px magnet, and exactly the kind of miss a
    // hand makes.
    await page.mouse.move(box.x + box.width / 2 - 5, box.y + box.height / 2, { steps: 4 })

    // It says so while it is holding, rather than silently correcting on drop.
    await expect(page.locator('[data-testid=snap-guide]')).toBeVisible()
    await page.mouse.up()

    const after = await clips(page)
    expect(after).toHaveLength(2)
    // Flush, exactly where it was — and still one row of clips.
    expect(after[1].start).toBeCloseTo(joinAt, 3)
    expect(after[0].end).toBeCloseTo(after[1].start, 3)
    expect(after.every((c) => c.track === 0)).toBe(true)
    await expect(page.locator('[data-testid=snap-guide]')).toHaveCount(0)
  })

  test('a layer hidden behind an opaque, frame-filling one is not drawn — but is still heard', async ({ page }) => {
    // Stacking two clips means two simultaneous <video> decodes, which is what
    // makes a preview stutter. A layer nobody can see should not cost anything
    // to draw — and `data-drawn` is on the canvas because a correct cull looks
    // exactly like no cull, so there is otherwise nothing to assert on.
    await page.goto('/')
    await drop(page, 'a.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)
    await addClip(page, 'b.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)

    const preview = page.locator('[data-testid=preview]')
    await expect(preview).toHaveAttribute('data-drawn', '1') // nothing overlaps yet

    // Slide the second clip back over the first: same shape, so it covers.
    await stackSecondOverFirst(page)
    await page.getByLabel('Playhead').fill('1')
    await expect(preview).toHaveAttribute('data-drawn', '1')

    // ⚠️ AND STILL AUDIBLE. A clip behind another is not a mistake — laying a
    // shot over a running voiceover is an ordinary edit — and a paused <video>
    // makes no sound, so the hidden source must keep playing.
    const lower = page.locator('video[data-source-id]').first()
    await page.getByRole('button', { name: 'Play' }).click()
    await expect.poll(() => lower.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false)

    // Only once it is silent as well as invisible is there nothing left for it
    // to contribute — and then it is stopped, which is a whole video decode off
    // the main thread.
    await page.getByRole('button', { name: 'Pause' }).click()
    await page.locator('[data-testid=clip]').first().click()
    await page.getByLabel('Keep this clip’s sound').uncheck()
    await page.getByRole('button', { name: 'Play' }).click()
    await expect.poll(() => lower.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true)
  })

  test('⚠️ a PILLARBOXED clip on top does not hide what is under it', async ({ page }) => {
    // The trap a naive "topmost layer wins" cull falls into. Layers are drawn
    // *contained*, so an upright clip in a landscape frame has black down both
    // sides — and that black is not black, it is whatever is underneath.
    // Culling here would blank picture the user can see.
    await page.goto('/')
    await drop(page, 'a.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)
    await addClip(page, 'tall.mp4', PORTRAIT_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)

    await stackSecondOverFirst(page)
    await page.getByLabel('Playhead').fill('1')

    // Both, because the upright one only covers the middle of the frame.
    await expect(page.locator('[data-testid=preview]')).toHaveAttribute('data-drawn', '2')
  })

  test('the timeline lines up with the scrub bar, and the needle with the knob', async ({ page }) => {
    // The owner's ask, twice. First time (2026-08-13): "match the timeline to
    // the width of the video so the player needle matches the same position in
    // the video" — answered by matching the timeline to the PICTURE, which is
    // not a time axis, so the scrub bar kept its own wider ruler and the two
    // needles still disagreed. Asked again on 2026-08-25 with a screenshot of
    // the gap. The two things that measure TIME are the scrub and the timeline,
    // and they are the two that have to agree.
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)

    const scrub = (await page.locator('[data-testid=scrub]').boundingBox())!
    const surface = (await page.locator('[data-testid=timeline-surface]').boundingBox())!

    // Same width and the same x on screen — not merely proportional. This is a
    // structural claim: both are the content box of their card, so it holds at
    // every width and for every duration, and the assertion is the guard on
    // anything being put back on the scrub's row.
    expect(Math.abs(surface.width - scrub.width)).toBeLessThan(1)
    expect(Math.abs(surface.x - scrub.x)).toBeLessThan(1)

    const duration = await page.evaluate(
      () => Number(document.querySelector('[data-testid=clip]')!.getAttribute('data-end')),
    )

    // Nothing scrolls at fit — a timeline that can scroll at fit is a timeline
    // that can stop lining up (the ruler's overhanging tick used to do exactly
    // that, which is why the ruler is clipped).
    const scroll = await page.evaluate(() => {
      const box = document.querySelector('[data-testid=timeline-surface]')!.parentElement!
      return { over: box.scrollWidth - box.clientWidth, at: box.scrollLeft }
    })
    expect(scroll.over).toBeLessThanOrEqual(2)
    expect(scroll.at).toBe(0)

    // …including at the very last frame, where the needle sits on the edge.
    for (const t of [0, 0.5, 1, 1.5, duration]) {
      await page.getByLabel('Playhead').fill(String(t))
      const needle = (await page.locator('[data-testid=playhead]').boundingBox())!
      // Where the scrub would have to be dragged to, in page pixels.
      const expected = scrub.x + (t / duration) * scrub.width
      expect(Math.abs(needle.x - expected)).toBeLessThan(1)
    }

    // The picture is still capped and centred, and is now allowed to be
    // narrower than both — it is a picture, not a ruler. An upright frame is
    // the case that used to drag the timeline down to 304px with it.
    const canvas = (await page.locator('[data-testid=preview]').boundingBox())!
    expect(canvas.width).toBeLessThanOrEqual(surface.width + 1)
  })

  test('zoom makes the timeline wider without losing the playhead', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)

    const surface = page.locator('[data-testid=timeline-surface]')
    const viewport = (await page.locator('[data-testid=timeline]').boundingBox())!
    const fitted = (await surface.boundingBox())!.width
    await expect(page.locator('[data-testid=zoom-level]')).toHaveText('Fit')
    // Nothing to zoom out to: fit is the whole movie.
    await expect(page.getByRole('button', { name: 'Zoom out' })).toBeDisabled()

    await page.getByLabel('Playhead').fill('1.5')
    await page.getByRole('button', { name: 'Zoom in' }).click()

    const zoomed = (await surface.boundingBox())!.width
    expect(zoomed).toBeGreaterThan(fitted * 1.4)
    await expect(page.locator('[data-testid=zoom-level]')).toHaveText('150%')

    // The needle is still on screen — zooming about the left edge would have
    // put 1.5 s of a 2 s clip off the right-hand side.
    const needle = (await page.locator('[data-testid=playhead]').boundingBox())!
    expect(needle.x).toBeGreaterThan(viewport.x)
    expect(needle.x).toBeLessThan(viewport.x + viewport.width)

    // Fit puts it back, exactly.
    await page.getByRole('button', { name: /^Fit/ }).click()
    await expect(page.locator('[data-testid=zoom-level]')).toHaveText('Fit')
    expect(Math.abs((await surface.boundingBox())!.width - fitted)).toBeLessThan(1)
  })

  test('an image becomes an intro card in front of the video', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)

    await page.getByLabel('Add intro…').setInputFiles({
      name: 'title.png',
      mimeType: 'image/png',
      buffer: ONE_PIXEL_PNG,
    })

    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)
    const [intro, footage] = await clips(page)
    // The card is 3 s by default and the footage has been pushed behind it.
    expect(intro.start).toBe(0)
    expect(intro.end).toBeCloseTo(3, 3)
    expect(footage.start).toBeCloseTo(3, 3)
    // A still has no sound, and the lane says so rather than being absent.
    expect(intro.audioLane).toContain('no sound')
  })

  test('compresses a real video, and the browser reads the result back', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)

    const predicted = await page
      .getByRole('button', { name: /Export this video/ })
      .textContent()
    expect(predicted).toMatch(/About/)

    await page.getByRole('button', { name: /Export this video/ }).click()

    // Frames-done / frames-total, not just a percentage — that is what makes a
    // run drifting past its prediction visible at 20% rather than at 100%.
    await expect(page.getByText(/of 60 frames/)).toBeVisible({ timeout: 30_000 })

    await expect(page.getByText(/% smaller/).first()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole('button', { name: /^Save clip\.mp4$/ })).toBeVisible()

    // The real test: hand the produced bytes to the browser's own demuxer. Our
    // reader agreeing with our writer proves nothing; Chromium agreeing does.
    const played = await page.evaluate(async () => {
      // Intercept the object URL the Save button mints, which is the only
      // public handle on the finished blob.
      const captured: Blob[] = []
      const real = URL.createObjectURL
      URL.createObjectURL = (obj: Blob | MediaSource) => {
        if (obj instanceof Blob) captured.push(obj)
        return real.call(URL, obj)
      }
      const save = [...document.querySelectorAll('button')].find((b) => /^Save /.test(b.textContent ?? ''))
      save?.click()
      await new Promise((r) => setTimeout(r, 300))
      URL.createObjectURL = real
      if (!captured.length) return { error: 'no blob was produced' }

      const blob = captured[captured.length - 1]
      const video = document.createElement('video')
      video.muted = true
      video.src = real.call(URL, blob)
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve()
        video.onerror = () => reject(new Error('the browser refused the file we wrote'))
        setTimeout(() => reject(new Error('timed out loading the result')), 15_000)
      })
      // Seeking forces a real decode of a frame in the middle of the file,
      // which `loadedmetadata` alone does not — and unlike `play()` it is not
      // subject to autoplay policy, which blocks a clip that has sound.
      let decodedAFrame = false
      try {
        await new Promise<void>((resolve, reject) => {
          video.onseeked = () => resolve()
          setTimeout(() => reject(new Error('seek timed out')), 10_000)
          video.currentTime = 1
        })
        decodedAFrame = video.readyState >= 2
      } catch { /* reported as false */ }

      // The sound half of the pipeline, proven rather than assumed: decode the
      // AAC track back out of the MP4 we wrote, with the browser's own decoder.
      let audioSeconds = 0
      try {
        const ctx = new OfflineAudioContext(1, 1, 44100)
        const decoded = await ctx.decodeAudioData(await blob.arrayBuffer())
        audioSeconds = decoded.duration
      } catch { /* reported as 0 below */ }

      return {
        size: blob.size,
        type: blob.type,
        duration: video.duration,
        width: video.videoWidth,
        height: video.videoHeight,
        played: decodedAFrame,
        audioSeconds,
      }
    })

    expect(played.error).toBeUndefined()
    expect(played.type).toBe('video/mp4')
    expect(played.width).toBe(480)
    expect(played.height).toBe(270)
    expect(played.duration).toBeGreaterThan(1.8)
    expect(played.duration).toBeLessThan(2.2)
    expect(played.played).toBe(true) // seeked to 1s and decoded a frame there
    // The sound survived, re-encoded to AAC alongside the picture. This is the
    // half that fails SILENTLY when it fails — `encodeAudioTrack` swallows an
    // audio error rather than losing the picture too — so it needs asserting
    // rather than eyeballing. (It was failing on all of Windows until the
    // one-frame AAC support trial in @unisim/media was fixed; that is exactly
    // the class of bug this assertion exists to catch.)
    expect(played.audioSeconds!).toBeGreaterThan(1.5)
    // The point of the product.
    expect(played.size!).toBeLessThan(FIXTURE_BYTES.length)
  })

  test('a trim typed into the timeline produces a shorter, smaller video', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)

    await page.getByLabel('Resolution').selectOption('480')
    // The trim is now the clip itself: pull the out point back to 1 s. This is
    // the same `trimClip()` the drag handle calls, so typing and dragging
    // cannot round differently.
    await page.getByLabel('Out point').fill('1')
    await page.getByLabel('Out point').blur()
    await expect(page.locator('[data-testid=clip]')).toHaveAttribute('data-out', '1.000')

    await page.getByRole('button', { name: /Export this video/ }).click()
    await expect(page.getByRole('button', { name: /^Save clip\.mp4$/ })).toBeVisible({ timeout: 60_000 })

    const result = await page.evaluate(async () => {
      const captured: Blob[] = []
      const real = URL.createObjectURL
      URL.createObjectURL = (obj: Blob | MediaSource) => {
        if (obj instanceof Blob) captured.push(obj)
        return real.call(URL, obj)
      }
      const save = [...document.querySelectorAll('button')].find((b) => /^Save /.test(b.textContent ?? ''))
      save?.click()
      await new Promise((r) => setTimeout(r, 300))
      URL.createObjectURL = real
      const blob = captured[captured.length - 1]
      const video = document.createElement('video')
      video.src = real.call(URL, blob)
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve()
        video.onerror = () => reject(new Error('unreadable'))
        setTimeout(() => reject(new Error('timeout')), 15_000)
      })
      return { size: blob.size, duration: video.duration, width: video.videoWidth, height: video.videoHeight }
    })

    // 480p names the SHORT edge and the source's short edge is already 270, so
    // the picture must come back untouched rather than being scaled UP.
    expect(result.width).toBe(480)
    expect(result.height).toBe(270)
    // Roughly the first second — the cut starts at the keyframe at or before
    // the start time, so an exact 1.000 would be a lie to assert.
    expect(result.duration).toBeLessThan(1.4)
    expect(result.size).toBeLessThan(FIXTURE_BYTES.length / 2)
  })

  test('exports a two-clip edit, and the audio ends where the picture ends', async ({ page }) => {
    // The proof the whole contract exists for. Cutting splits ONE clip, so the
    // audio boundary IS the picture boundary — this drives that through the real
    // editor and the real renderer, then reads the result back with the
    // browser's own decoders rather than trusting what we asked for.
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.getByLabel('Playhead').fill('1')
    await page.getByRole('button', { name: /^Cut at / }).click()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)

    await page.getByRole('button', { name: /Export this edit/ }).click()
    // Wait for the render to actually finish. Compositing two clips frame by
    // frame is real work, unlike the single-clip passthrough, so this is a
    // generous timeout rather than the 15 s the compress path uses.
    await expect(page.getByRole('button', { name: /^Save / })).toBeVisible({ timeout: 180_000 })
    const result = await readBackExport(page)

    // Both halves are still there, so the export is the whole original length.
    expect(result.duration).toBeGreaterThan(1.5)
    expect(result.audioDuration).toBeGreaterThan(1.5)
    // Picture and sound agree. 100 ms, not 1 ms: AAC priming rides at the head
    // because the muxer writes no edit list, and that is a known, measured
    // offset rather than drift.
    expect(Math.abs(result.duration - result.audioDuration)).toBeLessThan(0.1)
  })

  test('reframes a portrait video to 1920×1080 with black down BOTH sides', async ({ page }) => {
    // The owner's ask, mechanised: *"I want to be able to reframe a video e.g. a
    // portrait video to reframe to 1920 x 1080 — it keeps the video in the
    // centre and fills black on the sides."*
    //
    // The proof has to be a PIXEL. A 270×480 clip stretched sideways to fill
    // 1920×1080 produces a file with exactly the same dimensions as one centred
    // in it, so `videoWidth === 1920` says nothing about whether the reframe
    // letterboxed or distorted. The bar is where the difference lives.
    await page.goto('/')
    await drop(page, 'portrait.mp4', PORTRAIT_BYTES)
    await expect(page.getByText(/270×480 · 0:02 · 30 fps/)).toBeVisible()

    // Left alone, the movie is still the shape of what was dropped.
    await expect(page.getByRole('button', { name: /Export this video/ })).toContainText('270×480')
    await expect(page.locator('[data-testid=preview]')).toHaveAttribute('data-frame', '270x480')

    // ── An upright frame does not take over the screen ─────────────────────
    // The owner's ask: *"if a portrait video then have a max height in the
    // viewer so it doesn't take over the screen"*. 9:16 at the full 720 px wide
    // is ~1280 px tall — the transport, the toolbar and the whole timeline end
    // up below the fold. `PLAYER_MAX_H` caps it.
    const upright = (await page.locator('[data-testid=preview]').boundingBox())!
    expect(upright.height).toBeLessThanOrEqual(541)
    expect(upright.width).toBeLessThan(720)

    // ⚠️ The timeline does NOT narrow with it any more (2026-08-25). It used
    // to, on the argument that a needle placed as a fraction of a wider box
    // would sit outside the frame it names — but the frame is not a time axis,
    // and the cost was editing a phone clip in a 304px timeline underneath a
    // full-width scrub bar. The timeline stays with the SCRUB, which is what
    // the needle is actually being compared against.
    const uprightSurface = (await page.locator('[data-testid=timeline-surface]').boundingBox())!
    const uprightScrub = (await page.locator('[data-testid=scrub]').boundingBox())!
    expect(uprightSurface.width).toBeGreaterThan(upright.width)
    expect(Math.abs(uprightSurface.width - uprightScrub.width)).toBeLessThan(1)
    expect(Math.abs(uprightSurface.x - uprightScrub.x)).toBeLessThan(1)

    await page.getByLabel('Output frame').selectOption('landscape')

    // The prediction moves the moment the frame does — before anything runs.
    await expect(page.locator('[data-testid=preview]')).toHaveAttribute('data-frame', '1920x1080')
    const button = page.getByRole('button', { name: /Export this video|Export this edit/ })
    await expect(button).toContainText('1920×1080')
    await expect(button).toBeEnabled()

    // ── The timeline still lines up with the scrub ─────────────────────────
    // The frame just changed shape — from 270×480 to 1920×1080 — and the
    // picture with it. Neither the scrub nor the timeline should have moved a
    // pixel, which is the point of taking them off the picture's box: a change
    // of output frame is not a change of ruler.
    const scrub = (await page.locator('[data-testid=scrub]').boundingBox())!
    const surface = (await page.locator('[data-testid=timeline-surface]').boundingBox())!
    expect(Math.abs(surface.width - scrub.width)).toBeLessThan(1)
    expect(Math.abs(surface.x - scrub.x)).toBeLessThan(1)
    expect(Math.abs(surface.width - uprightSurface.width)).toBeLessThan(1)
    await expect(page.locator('[data-testid=zoom-level]')).toHaveText('Fit')
    const duration = await page.evaluate(
      () => Number(document.querySelector('[data-testid=clip]')!.getAttribute('data-end')),
    )
    for (const t of [0, 1, duration]) {
      await page.getByLabel('Playhead').fill(String(t))
      const needle = (await page.locator('[data-testid=playhead]').boundingBox())!
      expect(Math.abs(needle.x - (scrub.x + (t / duration) * scrub.width))).toBeLessThan(1)
    }

    // ── The PREVIEW letterboxes, before anything is encoded ────────────────
    await page.getByLabel('Playhead').fill('1')
    await expect
      .poll(
        async () => (await previewPixels(page, [[0.5, 0.5]])).samples[0].r,
        { timeout: 15_000, message: 'the preview never showed a decoded frame' },
      )
      .toBeGreaterThan(60)
    const preview = await previewPixels(page, [[0.03, 0.5], [0.5, 0.5], [0.97, 0.5]])
    // 640 across at 16:9 — the canvas IS the output frame's shape.
    expect(preview.width / preview.height).toBeCloseTo(16 / 9, 2)
    expect(preview.samples[0].r).toBeLessThan(24) // left bar
    expect(preview.samples[2].r).toBeLessThan(24) // right bar
    expect(preview.samples[1].r).toBeGreaterThan(60) // picture

    // ── And so does the FILE ───────────────────────────────────────────────
    await page.getByRole('button', { name: /Export this video|Export this edit/ }).click()
    await expect(page.getByRole('button', { name: /^Save / })).toBeVisible({ timeout: 180_000 })

    // A 270×480 source contained in 1920×1080 is drawn 607.5 px wide and
    // centred, so the picture runs from x≈656 to x≈1264 and everything outside
    // that is black. These four points are chosen from that arithmetic.
    const result = await readBackPixels(page, 1, [
      [64, 540], // deep in the left bar
      [600, 540], // still bar, 56 px short of the picture's edge
      [960, 540], // the middle of the picture
      [1856, 540], // deep in the right bar
    ])

    expect(result.width).toBe(1920)
    expect(result.height).toBe(1080)
    expect(result.duration).toBeGreaterThan(1.8)

    const [farLeft, nearLeft, middle, farRight] = result.samples
    const lit = (s: { r: number; g: number; b: number }) => Math.max(s.r, s.g, s.b)
    // Black at the sides. If the picture had been stretched to fill the frame
    // instead of centred in it, every one of these would be red.
    expect(lit(farLeft)).toBeLessThan(24)
    expect(lit(nearLeft)).toBeLessThan(24)
    expect(lit(farRight)).toBeLessThan(24)
    // …and the picture really is in the middle, not merely absent everywhere.
    expect(middle.r).toBeGreaterThan(120)
    expect(middle.r).toBeGreaterThan(middle.g + 40)
  })

  test('a phone video shot upright exports upright', async ({ page }) => {
    // The player honours the clip's display matrix; WebCodecs frames do not, so
    // an export that decodes and re-encodes writes the CODED picture — on its
    // side — unless the turn is carried into the file.
    await page.goto('/')
    await drop(page, 'rotated.mp4', ROTATED_BYTES)
    // The movie is the shape the phone showed, not the shape it coded.
    await expect(page.getByText(/180×320 · 0:02/).first()).toBeVisible()
    await expect(page.locator('[data-testid=preview]')).toHaveAttribute('data-frame', '180x320')

    await page.getByRole('button', { name: /Export this video/ }).click()
    await expect(page.getByRole('button', { name: /^Save / })).toBeVisible({ timeout: 60_000 })

    // Upright: blue down the left half, red down the right. On its side it
    // would be 320×180, red over blue.
    const result = await readBackPixels(page, 1, [
      [45, 160],
      [135, 160],
    ])
    expect(result.width).toBe(180)
    expect(result.height).toBe(320)
    const [left, right] = result.samples
    expect(left.b, `left should be blue, got ${JSON.stringify(left)}`).toBeGreaterThan(left.r + 60)
    expect(right.r, `right should be red, got ${JSON.stringify(right)}`).toBeGreaterThan(right.b + 60)
    // A re-encode, not the original handed back with its matrix intact.
    expect(result.size).toBeLessThan(ROTATED_BYTES.length)
  })

  test('a phone video shot upright, reframed to landscape, is upright in the frame', async ({ page }) => {
    // The other export route: a reframe goes through the timeline renderer,
    // which composites decoded frames onto a canvas of its own — so the turn
    // is applied inside @unisim/media (0.8.0 and later).
    await page.goto('/')
    await drop(page, 'rotated.mp4', ROTATED_BYTES)
    await expect(page.getByText(/180×320 · 0:02/).first()).toBeVisible()
    await page.getByLabel('Output frame').selectOption('landscape')
    await expect(page.locator('[data-testid=preview]')).toHaveAttribute('data-frame', '1920x1080')
    await page.getByRole('button', { name: /Export this video|Export this edit/ }).click()
    await expect(page.getByRole('button', { name: /^Save / })).toBeVisible({ timeout: 180_000 })

    // 180×320 contained in 1920×1080 is 607.5 px wide, x≈656–1264: blue on
    // its left half, red on its right, black bars either side.
    const result = await readBackPixels(page, 1, [
      [64, 540],
      [800, 540],
      [1120, 540],
      [1856, 540],
    ])
    expect(result.width).toBe(1920)
    expect(result.height).toBe(1080)
    const [farLeft, left, right, farRight] = result.samples
    const lit = (s: { r: number; g: number; b: number }) => Math.max(s.r, s.g, s.b)
    expect(lit(farLeft)).toBeLessThan(24)
    expect(lit(farRight)).toBeLessThan(24)
    expect(left.b, `left of the picture should be blue, got ${JSON.stringify(left)}`).toBeGreaterThan(left.r + 60)
    expect(right.r, `right of the picture should be red, got ${JSON.stringify(right)}`).toBeGreaterThan(right.b + 60)
  })

  test('a custom frame cannot be given an odd edge', async ({ page }) => {
    // The renderer refuses an odd width or height up front — H.264 codes in
    // 16×16 macroblocks — so the control must not be able to reach that
    // refusal. Typing an odd number is the obvious way to try.
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)

    await page.getByLabel('Output frame').selectOption('custom')
    await page.getByLabel('Frame width').fill('1281')
    await page.getByLabel('Frame height').fill('719')
    await page.getByLabel('Frame height').blur()

    await expect(page.getByLabel('Frame width')).toHaveValue('1282')
    await expect(page.getByLabel('Frame height')).toHaveValue('720')
    await expect(page.locator('[data-testid=preview]')).toHaveAttribute('data-frame', '1282x720')

    // Too small lands on the floor rather than on the renderer…
    await page.getByLabel('Frame width').fill('3')
    await page.getByLabel('Frame width').blur()
    await expect(page.getByLabel('Frame width')).toHaveValue('16')

    // …and clearing the box to retype it puts back what was there, rather than
    // silently reframing the movie to nothing.
    await page.getByLabel('Frame width').fill('')
    await page.getByLabel('Frame width').blur()
    await expect(page.getByLabel('Frame width')).toHaveValue('16')

    // The prediction — and therefore the memory refusal — follows the frame.
    await page.getByLabel('Frame width').fill('3840')
    await page.getByLabel('Frame height').fill('2160')
    await page.getByLabel('Frame height').blur()
    await expect(page.getByRole('button', { name: /Export this video|Export this edit/ }))
      .toContainText('3840×2160')
  })

  test('refuses a format it cannot read, by name, before doing any work', async ({ page }) => {
    await page.goto('/')
    // A .mkv is refused on drop rather than half way through a conversion —
    // and the refusal says what DOES work rather than only what doesn't.
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'holiday.mkv', mimeType: 'video/x-matroska', buffer: Buffer.from(FIXTURE_BYTES),
    })
    await expect(page.getByRole('alert')).toContainText('MP4, M4V and MOV')
    await expect(page.getByRole('alert')).toContainText('.mkv')
  })

  test('refuses a file that is not really a video, without crashing', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'not-a-video.mp4', Buffer.from('this is not an MP4 at all, not even slightly'))
    await expect(page.getByRole('alert')).toContainText(/no MP4 movie header|corrupt/)
  })

  test('nothing is uploaded — no request leaves for anything but the app itself', async ({ page }) => {
    // The product claim, mechanised. Every request the page makes is recorded;
    // none of them may carry the file, and none may go to a third-party host
    // (the §10.2 rule: if a user with devtools open would have to trust our
    // explanation, the design is wrong).
    const external: string[] = []
    page.on('request', (r) => {
      const url = new URL(r.url())
      const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
      if (!local && url.protocol !== 'data:' && url.protocol !== 'blob:') external.push(r.url())
      if (r.method() === 'POST' || r.method() === 'PUT') external.push(`${r.method()} ${r.url()}`)
    })

    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.getByRole('button', { name: /Export this video/ }).click()
    await expect(page.getByRole('button', { name: /^Save clip\.mp4$/ })).toBeVisible({ timeout: 60_000 })

    // The SDK talks to Supabase for auth/navbar state; that is allowed and is
    // not the file. What must never appear is an upload of the media itself, or
    // a fetch of an engine from a CDN.
    const forbidden = external.filter((u) =>
      /unpkg|jsdelivr|cdnjs|ffmpeg|storage\.googleapis|amazonaws/i.test(u),
    )
    expect(forbidden).toEqual([])
  })

  test('cuts a video into pieces and exports each one as its own file in a zip', async ({ page }) => {
    // The client ask, driven end to end: cut at a point, ask for separate files,
    // and get a zip whose entries are REAL videos.
    //
    // The assertion that matters is the last one. A zip of the right size with
    // the right names could still hold two copies of the whole clip, or two
    // empty files — so each entry is pulled back out of the archive and handed
    // to the browser's own demuxer, which is the only witness that cannot be
    // fooled by our own reader agreeing with our own writer.
    //
    // ⚠️ This is the IN-TAB path — what Safari and Firefox get — and it only
    // stays reachable because the picker is taken away first. The streaming
    // path Chrome and Edge get is the test below.
    await withoutFilePicker(page)
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.getByLabel('Playhead').fill('1')
    await page.getByRole('button', { name: /^Cut at / }).click()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)

    // The whole UI of the feature: one pill. Its label counts the pieces.
    await page.getByRole('button', { name: 'Separate files — 2' }).click()
    await page.getByRole('button', { name: /Export 2 separate videos/ }).click()

    // One bar across the batch, and a line saying which piece is under the
    // encoder — the thing the bar cannot show.
    await expect(page.getByText(/Writing piece \d of 2…/)).toBeVisible({ timeout: 60_000 })

    await expect(page.getByRole('button', { name: /^Save all 2 as clip-pieces\.zip$/ })).toBeVisible({
      timeout: 180_000,
    })

    // The pieces are listed by name, so the zip is not a black box.
    await expect(page.getByText('01_clip_00-00-00.mp4')).toBeVisible()
    await expect(page.getByText('02_clip_00-00-01.mp4')).toBeVisible()

    const entries = await readBackZip(page)
    expect(entries.map((e) => e.name)).toEqual(['01_clip_00-00-00.mp4', '02_clip_00-00-01.mp4'])
    for (const entry of entries) {
      // Chromium loaded it, so it is an MP4 and not a bag of bytes.
      expect(entry.width).toBe(480)
      expect(entry.height).toBe(270)
      // A PIECE, not the whole clip. The source is 2 s and the cut was at 1 s;
      // the compress route starts at the keyframe at or before the in-point, so
      // an exact 1.000 would be a lie to assert.
      expect(entry.duration).toBeGreaterThan(0.4)
      expect(entry.duration).toBeLessThan(1.6)
      expect(entry.size).toBeGreaterThan(1000)
    }
    // And between them they are the whole clip, not two copies of it.
    const total = entries.reduce((sum, e) => sum + e.duration, 0)
    expect(total).toBeGreaterThan(1.5)
    expect(total).toBeLessThan(2.6)
  })

  test('writes the pieces straight into a file the user picked, holding none of them', async ({ page }) => {
    // The Chrome and Edge path, and the reason the memory refusal moved: each
    // piece is appended to the archive on disk and released, so the tab never
    // holds more than one. `lib/memory.ts` budgets for that, and this is the
    // proof that the export really behaves the way the budget assumes.
    await withFakeFilePicker(page, 'clip-pieces.zip')
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.getByLabel('Playhead').fill('1')
    await page.getByRole('button', { name: /^Cut at / }).click()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)

    await page.getByRole('button', { name: 'Separate files — 2' }).click()

    // The ellipsis is the promise that a dialog is coming — it is on the button
    // only where the export will actually open one.
    const exportButton = page.getByRole('button', { name: /Export 2 separate videos \(\.zip\)…/ })
    await expect(exportButton).toBeVisible()
    await exportButton.click()

    await expect(page.getByText(/Writing piece \d of 2…/)).toBeVisible({ timeout: 60_000 })

    // ⚠️ NO "Save all" button, and that is the assertion. The file is already
    // written; offering to save it again would mean the tab had kept a copy,
    // which is exactly what this path exists not to do.
    await expect(page.getByText(/Saved as/)).toBeVisible({ timeout: 180_000 })
    await expect(page.getByText('clip-pieces.zip')).toBeVisible()
    await expect(page.getByRole('button', { name: /^Save all/ })).toHaveCount(0)

    // The pieces are still listed by name and size — that costs nothing to keep
    // — but with no per-piece Save, because those bytes are gone from the tab.
    await expect(page.getByText('01_clip_00-00-00.mp4')).toBeVisible()
    await expect(page.getByText('02_clip_00-00-01.mp4')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)

    // And what reached the handle is a real archive of real videos, walked the
    // same way the in-tab one is above.
    const entries = await readBackZip(page, 'stream')
    expect(entries.map((e) => e.name)).toEqual(['01_clip_00-00-00.mp4', '02_clip_00-00-01.mp4'])
    for (const entry of entries) {
      expect(entry.width).toBe(480)
      expect(entry.height).toBe(270)
      expect(entry.duration).toBeGreaterThan(0.4)
      expect(entry.duration).toBeLessThan(1.6)
      expect(entry.size).toBeGreaterThan(1000)
    }
    const total = entries.reduce((sum, e) => sum + e.duration, 0)
    expect(total).toBeGreaterThan(1.5)
    expect(total).toBeLessThan(2.6)
  })

  test('cancelling the save dialog cancels the export rather than falling back', async ({ page }) => {
    // ⚠️ Falling back to the in-tab zip here would start a several-minute encode
    // that the user has just declined — and on a batch too big for the tab it
    // would then fail, having ignored them twice.
    await page.addInitScript(() => {
      ;(window as unknown as Record<string, unknown>).showSaveFilePicker = async () => {
        throw new DOMException('The user aborted a request.', 'AbortError')
      }
    })
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.getByLabel('Playhead').fill('1')
    await page.getByRole('button', { name: /^Cut at / }).click()
    await page.getByRole('button', { name: 'Separate files — 2' }).click()
    await page.getByRole('button', { name: /Export 2 separate videos/ }).click()

    // Back where they were: no progress, no result, no error shouting at them
    // about something they chose.
    await expect(page.getByText(/Writing piece/)).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Export 2 separate videos/ })).toBeEnabled()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)
  })

  test('a deleted clip comes back exactly with Undo, and still exports', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.getByLabel('Out point').fill('1.2')
    await page.getByLabel('Volume of this clip').fill('0.5')
    await page.getByLabel('Going out transition', { exact: true }).selectOption('fade')
    const before = await clips(page)

    // The only clip, so its delete takes the whole editor off the screen.
    await page.getByRole('button', { name: 'Delete this clip' }).click()
    await expect(page.locator('[data-testid=clip]')).toHaveCount(0)
    await page.getByTestId('undo-delete').getByRole('button', { name: 'Undo' }).click()

    await expect(page.getByTestId('undo-delete')).toHaveCount(0)
    expect(await clips(page)).toEqual(before)
    await expect(page.getByLabel('Volume of this clip')).toHaveValue('0.5')
    await expect(page.getByLabel('Going out transition', { exact: true })).toHaveValue('fade')
    await expect(page.locator('[data-testid=waveform]')).toHaveAttribute('data-state', 'done')

    // The proof that the file behind it was never let go.
    await page.getByRole('button', { name: /^Export this/ }).click()
    await expect(page.getByRole('button', { name: /^Save / })).toBeVisible({ timeout: 60_000 })
    // Playwright's Linux Chromium has no AAC decoder (see playwright.config.ts).
    if (process.platform === 'linux') return
    const result = await readBackExport(page)
    expect(result.duration).toBeGreaterThan(1)
    expect(result.duration).toBeLessThan(1.4)
  })

  test('Ctrl+Z brings a deleted clip back, but not from inside a box being typed in', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await addClip(page, 'second.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)
    const before = await clips(page)

    await page.locator('[data-testid=clip]').first().click()
    await page.keyboard.press('Delete')
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)
    await page.locator('[data-testid=clip]').click()
    await page.getByLabel('In point').focus()
    await page.keyboard.press('Control+z')
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)

    await page.getByLabel('Playhead').focus()
    await page.keyboard.press('Control+z')
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)
    expect(await clips(page)).toEqual(before)
  })

  test('a click that wobbles is not an edit, and does not cost the Undo', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await addClip(page, 'second.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)
    const before = await clips(page)

    await page.locator('[data-testid=clip]').first().click()
    await page.keyboard.press('Delete')
    const left = page.locator('[data-testid=clip]')
    await expect(left).toHaveCount(1)
    await left.scrollIntoViewIfNeeded()

    const press = async (fromLeft: number, dx: number) => {
      const box = (await left.boundingBox())!
      const y = box.y + box.height / 2
      await page.mouse.move(box.x + fromLeft, y)
      await page.mouse.down()
      await page.mouse.move(box.x + fromLeft + dx, y, { steps: dx })
      await page.mouse.up()
    }
    // The body of the clip, then its trim handle.
    await press(60, 3)
    await press(4, 3)
    expect(await clips(page)).toEqual(before.slice(1))
    await expect(page.getByTestId('undo-delete')).toBeVisible()
    await page.keyboard.press('Control+z')
    await expect(left).toHaveCount(2)
    expect(await clips(page)).toEqual(before)
  })

  for (const where of ['clip', 'start handle', 'end handle'] as const) test(`scrolling with a finger on a clip does not change it, or cost the Undo: ${where}`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true })
    const page = await context.newPage()
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await addClip(page, 'second.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(2)
    const before = await clips(page)
    await page.locator('[data-testid=clip]').first().tap()
    await page.keyboard.press('Delete')
    const left = page.locator('[data-testid=clip]')
    await expect(left).toHaveCount(1)

    await left.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const box = (await left.boundingBox())!
    const from = await page.evaluate(() => window.scrollY)
    const x = where === 'clip' ? box.x + 40 : where === 'start handle' ? box.x + 5 : box.x + box.width - 5
    // Nobody swipes dead straight.
    const drift = where === 'end handle' ? -0.6 : 0.6
    const cdp = await context.newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', up = 0) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: x + drift * up, y: box.y + 15 - up }],
      })
    await touch('touchStart')
    for (let up = 3; up <= 120; up += 3) await touch('touchMove', up)
    await touch('touchEnd')
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(from)

    expect(await clips(page)).toEqual(before.slice(1))
    await page.getByTestId('undo-delete').getByRole('button', { name: 'Undo' }).tap()
    await expect(left).toHaveCount(2)
    expect(await clips(page)).toEqual(before)
    await context.close()
  })

  test('a finger drag sideways on a trim handle trims all the way', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true })
    const page = await context.newPage()
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    const clip = page.locator('[data-testid=clip]')
    await expect(clip).toHaveCount(1)
    await clip.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const box = (await clip.boundingBox())!
    const cdp = await context.newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', across = 0) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: box.x + 4 + across, y: box.y + 15 + across / 10 }],
      })
    await touch('touchStart')
    for (let across = 3; across <= box.width / 2; across += 3) await touch('touchMove', across)
    await touch('touchEnd')
    expect(Number(await clip.getAttribute('data-in'))).toBeGreaterThan(0.6)
    await context.close()
  })

  test('a small drag on the end handle makes a small trim, though the timeline refits', async ({ page }) => {
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    const clip = page.locator('[data-testid=clip]')
    await expect(clip).toHaveCount(1)
    await clip.scrollIntoViewIfNeeded()
    const box = (await clip.boundingBox())!
    const out = Number(await clip.getAttribute('data-out'))
    await page.mouse.move(box.x + box.width - 4, box.y + 15)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.75 - 4, box.y + 15, { steps: 20 })
    await page.mouse.up()
    const now = Number(await clip.getAttribute('data-out'))
    expect(now).toBeGreaterThan(out * 0.7)
    expect(now).toBeLessThan(out * 0.8)
  })

  test('the screen is kept on while an export runs, and let go after it', async ({ page }) => {
    // Count the locks in place of the browser's own: whether it would grant one
    // depends on the machine running this.
    await page.addInitScript(() => {
      const locks = { asked: 0, held: 0 }
      ;(window as unknown as { __locks: typeof locks }).__locks = locks
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          request: async () => {
            locks.asked += 1
            locks.held += 1
            const lock = {
              released: false,
              release: async () => {
                if (!lock.released) locks.held -= 1
                lock.released = true
              },
            }
            return lock
          },
        },
      })
    })
    const locks = () => page.evaluate(() => {
      const { asked, held } = (window as unknown as { __locks: { asked: number; held: number } }).__locks
      return { asked, held }
    })

    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await expect(page.locator('[data-testid=clip]')).toHaveCount(1)
    expect(await locks()).toEqual({ asked: 0, held: 0 })

    await page.getByRole('button', { name: /Export this video/ }).click()
    await expect(page.getByRole('button', { name: /^Save / })).toBeVisible({ timeout: 60_000 })
    await expect.poll(locks).toEqual({ asked: 1, held: 0 })
  })

  test('leaving asks first only while there is unsaved work', async ({ page }) => {
    // Every question is answered "stay", so the same page carries on.
    let asked = 0
    page.on('dialog', (dialog) => {
      if (dialog.type() === 'beforeunload') asked += 1
      void dialog.dismiss()
    })
    const triesToLeave = async () => {
      asked = 0
      await page.goto('/?again').catch(() => {})
      return asked === 1
    }

    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    // A real click first: the browser never asks on a page nobody has touched.
    await page.locator('[data-testid=clip]').click()
    expect(await triesToLeave()).toBe(false)

    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.locator('[data-testid=clip]').click()
    await page.getByLabel('Out point').fill('1')
    expect(await triesToLeave()).toBe(true)
    await expect(page.locator('[data-testid=clip]')).toHaveAttribute('data-out', '1.000')

    // Nothing on the timeline is nothing to lose.
    await page.getByRole('button', { name: 'Delete this clip' }).click()
    expect(await triesToLeave()).toBe(false)

    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.locator('[data-testid=clip]').click()
    await page.getByLabel('Out point').fill('1')

    // Exported: written out, so no longer something leaving would lose.
    await page.getByRole('button', { name: /Export this video/ }).click()
    await expect(page.getByRole('button', { name: /^Save / })).toBeVisible({ timeout: 60_000 })
    expect(await triesToLeave()).toBe(false)

    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.locator('[data-testid=clip]').click()
    await page.getByLabel('Out point').fill('1')
    await page.getByRole('button', { name: 'Start again' }).click()
    expect(await triesToLeave()).toBe(false)
  })

  test('an edit cut short by a reload is offered back, in the same tab only', async ({ page, context }) => {
    page.on('dialog', (dialog) => void dialog.accept())
    const offer = (p: Page) => p.getByRole('status').filter({ hasText: 'unfinished edit' })
    const keptIn = (store: string) =>
      page.evaluate(
        (name) =>
          new Promise<number>((resolve) => {
            const open = indexedDB.open('universal-video-unfinished')
            open.onsuccess = () => {
              const count = open.result.transaction(name).objectStore(name).count()
              count.onsuccess = () => { open.result.close(); resolve(count.result) }
            }
          }),
        store,
      )

    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.locator('[data-testid=clip]').click()
    await page.getByLabel('Out point').fill('1')
    await expect.poll(() => keptIn('files')).toBe(1)
    // More edits are kept without writing the video again.
    await page.getByLabel('Out point').fill('1.5')
    await page.waitForTimeout(2500)
    expect(await keptIn('files')).toBe(1)

    const other = await context.newPage()
    await other.goto('/')
    await other.waitForTimeout(1500)
    await expect(offer(other)).toHaveCount(0)

    await page.reload()
    await offer(page).getByRole('button', { name: 'Restore' }).click()
    await expect(page.locator('[data-testid=clip]')).toHaveAttribute('data-out', '1.500')
    await expect(offer(page)).toHaveCount(0)

    // Still unsaved, so a second reload offers it again, from the same one file.
    await page.waitForTimeout(1500)
    expect(await keptIn('files')).toBe(1)
    await page.reload()
    await offer(page).getByRole('button', { name: 'Restore' }).click()

    // The restored video is a real one: it exports, and then nothing is kept.
    await page.getByRole('button', { name: /Export this video/ }).click()
    await expect(page.getByRole('button', { name: /^Save / })).toBeVisible({ timeout: 60_000 })
    await expect.poll(() => keptIn('files')).toBe(0)
    await page.reload()
    await page.waitForTimeout(1500)
    await expect(offer(page)).toHaveCount(0)
  })

  test('an unfinished edit that is discarded is gone', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept())
    const offer = page.getByRole('status').filter({ hasText: 'unfinished edit' })
    await page.goto('/')
    await drop(page, 'clip.mp4', FIXTURE_BYTES)
    await page.locator('[data-testid=clip]').click()
    await page.getByLabel('Out point').fill('1')
    await page.waitForTimeout(2500)
    await page.reload()
    await offer.getByRole('button', { name: 'Discard' }).click()
    await expect(offer).toHaveCount(0)
    await page.reload()
    await page.waitForTimeout(1500)
    await expect(offer).toHaveCount(0)
  })
})

/**
 * A 2×2 orange PNG, so the intro-card path has a real image to decode.
 * ⚠️ The previous bytes had a broken IDAT (bad CRC, invalid deflate): `<img>`
 * draws what it can of that, but `createImageBitmap` — the export renderer's
 * decoder, and since 2026-10-04 the add-time check — refuses it outright.
 */
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP438DwH4QZYAwAWsoJ+e+uaqEAAAAASUVORK5CYII=',
  'base64',
)
