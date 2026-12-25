import { expect, test } from '@playwright/test'

// Browsers record fragmented MP4. It has to open, and export with its full
// length (lib/defrag.ts).
const MIME = 'video/mp4;codecs=avc1.42E01E,mp4a.40.2'

test('opens and exports an MP4 recorded by the browser', async ({ page }) => {
  await page.goto('/')
  const supported = await page.evaluate((m) => MediaRecorder.isTypeSupported(m), MIME)
  test.skip(!supported, 'this browser cannot record H.264 with AAC')

  await page.evaluate(async (mimeType) => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 240
    const g = canvas.getContext('2d')!
    const audio = new AudioContext()
    await audio.resume()
    const tone = audio.createOscillator()
    const out = audio.createMediaStreamDestination()
    tone.connect(out)
    tone.start()
    let n = 0
    const paint = setInterval(() => {
      g.fillStyle = `hsl(${(n++ * 12) % 360} 80% 50%)`
      g.fillRect(0, 0, 320, 240)
    }, 33)
    const stream = new MediaStream([...canvas.captureStream(30).getTracks(), ...out.stream.getTracks()])
    const recorder = new MediaRecorder(stream, { mimeType })
    const parts: Blob[] = []
    recorder.ondataavailable = (e) => parts.push(e.data)
    const stopped = new Promise((r) => (recorder.onstop = r))
    recorder.start(500)
    await new Promise((r) => setTimeout(r, 3000))
    recorder.stop()
    await stopped
    clearInterval(paint)
    await audio.close()
    const file = new File(parts, 'recording.mp4', { type: 'video/mp4' })
    const transfer = new DataTransfer()
    transfer.items.add(file)
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!
    input.files = transfer.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, MIME)

  await expect(page.locator('[data-clip]')).toHaveCount(1)
  await page.getByRole('button', { name: /Export this video/ }).click()
  await expect(page.getByRole('button', { name: /^Save / })).toBeVisible({ timeout: 60_000 })

  const seconds = await page.evaluate(async () => {
    const captured: Blob[] = []
    const real = URL.createObjectURL
    URL.createObjectURL = (o: Blob | MediaSource) => {
      if (o instanceof Blob) captured.push(o)
      return real.call(URL, o)
    }
    ;[...document.querySelectorAll('button')].find((b) => /^Save /.test(b.textContent ?? ''))?.click()
    await new Promise((r) => setTimeout(r, 300))
    URL.createObjectURL = real
    const video = document.createElement('video')
    video.src = real.call(URL, captured[captured.length - 1])
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve
      video.onerror = reject
    })
    return video.duration
  })
  expect(seconds).toBeGreaterThan(2.4)
  expect(seconds).toBeLessThan(3.6)
})
