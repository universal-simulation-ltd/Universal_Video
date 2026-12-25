/**
 * A file passed to this app by another Universal app in the same browser (the
 * two share an origin). It is left in IndexedDB, read once and deleted: nothing
 * goes over the network.
 *
 * Universal Recorder writes the other end: the database, store and row shape
 * here have to match its src/lib/handoff.ts.
 */
const DB_NAME = 'universal-handoff'
const STORE = 'files'
/** A file nobody collected in this long is stale, not a hand-off. */
const MAX_AGE_MS = 10 * 60 * 1000

interface Row { to: string; name: string; type: string; blob: Blob; at: number }

export function takeHandoff(): Promise<File | null> {
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'to' })
    req.onerror = () => resolve(null)
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction(STORE, 'readwrite')
      const get = tx.objectStore(STORE).get('video')
      get.onsuccess = () => tx.objectStore(STORE).delete('video')
      tx.oncomplete = () => {
        db.close()
        const row = get.result as Row | undefined
        resolve(row && Date.now() - row.at < MAX_AGE_MS ? new File([row.blob], row.name, { type: row.type }) : null)
      }
      tx.onerror = tx.onabort = () => { db.close(); resolve(null) }
    }
  })
}
