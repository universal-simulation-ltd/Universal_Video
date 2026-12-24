/**
 * The copy of an edit that hasn't been exported, for after a crash or a reload.
 *
 * The SDK's `useUnfinishedWork` keeps the edit itself (the clips, the frame, the
 * export settings: a few kB, once a second at most) and decides who is offered
 * it. The videos are the problem: writing them again with every nudge of a clip
 * would be gigabytes. So each file is written ONCE, here, and the edit only
 * names it.
 *
 * Only the tab the edit was made in is offered it (`thisTab`): nobody signs in
 * here, so the next person to open Video in this browser may be somebody else
 * (James, 2026-12-23). A closed tab's files go after a day, as its edit does.
 *
 * It is a safety net. Every failure means no copy, never a broken edit.
 */
import type { SourceId, Timeline, VideoSettings } from '@unisim/media'
import type { FrameChoice } from './frame'
import type { ExportMode } from './segments'

/** Past this the edit has no copy: it would fill the browser's allowance for every app here. */
export const MAX_KEPT_BYTES = 1024 * 1024 * 1024
/** And never more than this share of the room that is left. */
const MAX_SHARE = 0.5
const KEEP_OTHER_TAB_MS = 24 * 60 * 60 * 1000

const DB_NAME = 'universal-video-unfinished'
const FILES = 'files'
const TABS = 'tabs'

export interface UnfinishedEdit {
  timeline: Timeline
  settings: VideoSettings
  frame: FrameChoice
  mode: ExportMode
  /** Which kept file each source is. */
  files: Record<SourceId, string>
}

interface KeptFile { key: string; tab: string; file: Blob; name: string; type: string; lastModified: number }

/** Is there room to keep files of this size? `free` is null when the browser won't say. */
export function hasRoom(bytes: number, free: number | null): boolean {
  return bytes <= MAX_KEPT_BYTES && (free === null || bytes <= free * MAX_SHARE)
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(FILES, { keyPath: 'key' })
      req.result.createObjectStore(TABS, { keyPath: 'tab' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// One queue, so a delete always lands after the write before it.
let queue: Promise<unknown> = Promise.resolve()

function run<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  const next = queue.then(async () => {
    const db = await openDB()
    try {
      return await new Promise<T | undefined>((resolve, reject) => {
        const tx = db.transaction([FILES, TABS], mode)
        const req = work(tx)
        tx.oncomplete = () => resolve(req ? req.result : undefined)
        tx.onerror = tx.onabort = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  })
  queue = next.catch(() => {})
  return next
}

let tab: string | undefined
/** This tab's own id: it outlives a reload or a restored tab, not a closed one. */
function tabId(): string {
  if (tab) return tab
  try {
    tab = sessionStorage.getItem(DB_NAME) ?? crypto.randomUUID()
    sessionStorage.setItem(DB_NAME, tab)
  } catch {
    tab ??= String(Math.random())
  }
  return tab
}

const lockName = (id: string) => `${DB_NAME}:${id}`
let locked = false
/** While this page is open, no other tab may clear its files away. */
function holdTab(): void {
  if (locked || !navigator.locks) return
  locked = true
  void navigator.locks.request(lockName(tabId()), { mode: 'shared' }, () => new Promise(() => {})).catch(() => {})
}

/** The files already kept, by the `File` the editor holds. */
let kept = new Map<File, string>()

/** The edit as it is now, with every file in it kept. Throws when there is no room: the SDK then writes nothing. */
export async function takeCopy(edit: Omit<UnfinishedEdit, 'files'>, assets: Record<SourceId, { file: File }>): Promise<UnfinishedEdit> {
  const wanted = edit.timeline.sources.map((s) => ({ id: s.id, file: assets[s.id].file }))
  const total = [...new Set(wanted.map((w) => w.file))].reduce((sum, f) => sum + f.size, 0)
  const fresh = [...new Set(wanted.map((w) => w.file))].filter((f) => !kept.has(f))
  if (fresh.length) {
    const room = await navigator.storage?.estimate?.().catch(() => null)
    const free = room?.quota === undefined ? null : room.quota - (room.usage ?? 0)
    const size = fresh.reduce((sum, f) => sum + f.size, 0)
    if (total > MAX_KEPT_BYTES || !hasRoom(size, free)) throw new Error('No room for a copy')
  }
  holdTab()
  const mine = kept
  for (const file of fresh) {
    if (mine.has(file)) continue
    const key = crypto.randomUUID()
    mine.set(file, key)
    const row: KeptFile = { key, tab: tabId(), file, name: file.name, type: file.type, lastModified: file.lastModified }
    try {
      await run('readwrite', (tx) => tx.objectStore(FILES).put(row))
    } catch (e) {
      mine.delete(file)
      throw e
    }
  }
  await run('readwrite', (tx) => tx.objectStore(TABS).put({ tab: tabId(), savedAt: Date.now() }))
  return { ...edit, files: Object.fromEntries(wanted.map((w) => [w.id, mine.get(w.file)!])) }
}

/** The files of a kept edit, or null when any of them has gone. */
export async function readFiles(edit: UnfinishedEdit): Promise<Record<SourceId, File> | null> {
  const out: Record<SourceId, File> = {}
  const byKey = new Map<string, File>()
  for (const [id, key] of Object.entries(edit.files)) {
    if (!byKey.has(key)) {
      const row = await run<KeptFile | undefined>('readonly', (tx) => tx.objectStore(FILES).get(key))
      if (!row) return null
      byKey.set(key, new File([row.file], row.name, { type: row.type, lastModified: row.lastModified }))
    }
    out[id] = byKey.get(key)!
  }
  return out
}

/** A restored edit goes on using the files already kept for it. */
export function adoptFiles(edit: UnfinishedEdit, files: Record<SourceId, File>): void {
  holdTab()
  for (const [id, key] of Object.entries(edit.files)) kept.set(files[id], key)
}

function remove(keys: string[]): void {
  if (keys.length) void run('readwrite', (tx) => { for (const k of keys) tx.objectStore(FILES).delete(k) }).catch(() => {})
}

/** The edit is exported, or thrown away: its files are not needed. */
export function dropFiles(): void {
  const keys = [...kept.values()]
  kept = new Map()
  remove(keys)
}

export function dropFilesOf(edit: UnfinishedEdit): void {
  remove(Object.values(edit.files))
}

/** Clear away the files of tabs closed more than a day ago. */
export async function clearOldFiles(): Promise<void> {
  try {
    const held = new Set((await navigator.locks?.query?.())?.held?.map((l) => l.name) ?? [])
    const tabs = (await run<{ tab: string; savedAt: number }[]>('readonly', (tx) => tx.objectStore(TABS).getAll())) ?? []
    const old = new Set(
      tabs
        .filter((t) => t.tab !== tabId() && Date.now() - t.savedAt > KEEP_OTHER_TAB_MS && !held.has(lockName(t.tab)))
        .map((t) => t.tab),
    )
    if (!old.size) return
    await run('readwrite', (tx) => {
      for (const t of old) tx.objectStore(TABS).delete(t)
      const cursor = tx.objectStore(FILES).openCursor()
      cursor.onsuccess = () => {
        const at = cursor.result
        if (!at) return
        if (old.has((at.value as KeptFile).tab)) at.delete()
        at.continue()
      }
    })
  } catch {
    // Next time.
  }
}
