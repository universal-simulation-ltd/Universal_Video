import type { Timeline } from '@unisim/media'

/** Are these the same clips, in the same places, with the same settings? */
export function sameClips(a: Timeline, b: Timeline): boolean {
  return a.clips === b.clips || JSON.stringify(a.clips) === JSON.stringify(b.clips)
}

/**
 * Would closing the tab lose work?
 *
 * `safe` is the timeline as it last stood somewhere safe: as the files were
 * opened (they are still on the disk), or as it was last exported. Compared by
 * value rather than with a flag, so an edit that is undone again is not work.
 * An empty timeline has nothing in it to lose.
 */
export function hasUnsavedEdit(timeline: Timeline, safe: Timeline | null): boolean {
  if (!timeline.clips.length) return false
  if (!safe) return true
  return timeline.width !== safe.width || timeline.height !== safe.height || !sameClips(timeline, safe)
}
