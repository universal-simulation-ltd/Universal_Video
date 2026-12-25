import { expect, test } from '@playwright/test'

// Universal Recorder leaves a recording in the browser and opens this app.
test('opens a recording sent by Universal Recorder, once', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(async () => {
    const blob = await (await fetch('/Example_Video.mp4')).blob()
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('universal-handoff', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('files', { keyPath: 'to' })
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const tx = req.result.transaction('files', 'readwrite')
        tx.objectStore('files').put({ to: 'video', name: 'My recording.mp4', type: 'video/mp4', blob, at: Date.now() })
        tx.oncomplete = () => { req.result.close(); resolve() }
      }
    })
  })
  await page.goto('/?from=recorder')
  await expect(page.locator('[data-clip]')).toHaveCount(1)
  expect(new URL(page.url()).search).toBe('')
  await page.goto('/?from=recorder')
  await expect(page.locator('[data-clip]')).toHaveCount(0)
})
