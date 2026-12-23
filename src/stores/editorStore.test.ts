import { beforeEach, describe, expect, it } from 'vitest'
import { addSource, appendClip, cutAt, describeSource, emptyTimeline } from '../lib/edit'
import { hasUnsavedEdit } from '../lib/unsaved'
import { useEditorStore } from './editorStore'

const store = () => useEditorStore.getState()
const unsaved = () => hasUnsavedEdit(store().timeline, store().safeTimeline)

/** One ten-second video, opened and not yet touched. */
function open(id: string) {
  const source = describeSource(id, 'video', `${id}.mp4`, 10, 1920, 1080, true)
  const timeline = appendClip(addSource(emptyTimeline(), source, 30), id)
  useEditorStore.setState({ status: 'editing', timeline, safeTimeline: timeline })
}

beforeEach(() => store().reset())

describe('Undo for a deleted clip', () => {
  it('puts it back exactly: place, trims, sound and transitions', () => {
    open('a')
    useEditorStore.setState({ timeline: cutAt(cutAt(store().timeline, 3), 7) })
    const middle = store().timeline.clips.find((c) => c.startSec === 3)!.id
    store().trim(middle, 'out', 6)
    store().audio(middle, { gain: 0.4 })
    store().transition(middle, 'in', 'crossfade', 1)
    store().transition(middle, 'out', 'fade', 0.5)
    const before = structuredClone(store().timeline)

    store().select(middle)
    store().removeSelected()
    expect(store().timeline.clips).toHaveLength(2)
    store().undoDelete()

    expect(store().timeline).toEqual(before)
    expect(store().selectedClipId).toBe(middle)
    expect(store().deleted).toBeNull()
  })

  it('brings back the only clip, but keeps a frame chosen since', () => {
    open('a')
    const clips = store().timeline.clips
    store().select(clips[0].id)
    store().removeSelected()
    store().setFramePreset('portrait')
    const { width, height } = store().timeline
    store().undoDelete()
    expect(store().timeline).toMatchObject({ clips, width, height })
    expect(store().plan).not.toBeNull()
  })

  it('is retired by a newer edit and by starting again, not by a click', () => {
    open('a')
    useEditorStore.setState({ timeline: cutAt(store().timeline, 5) })
    const [left, right] = store().timeline.clips
    store().select(left.id)
    store().removeSelected()
    store().select(right.id)
    store().drag(right.id, right.startSec, right.track)
    expect(store().deleted).not.toBeNull()
    store().drag(right.id, 0, 0)
    expect(store().deleted).toBeNull()

    store().select(right.id)
    store().removeSelected()
    store().reset()
    store().undoDelete()
    expect(store().timeline.clips).toHaveLength(0)
  })

  it('is retired when its card is made shorter than it was', () => {
    const card = describeSource('card', 'image', 'card.png', 3, 100, 100, false)
    useEditorStore.setState({ timeline: cutAt(appendClip(addSource(emptyTimeline(), card), 'card'), 1.5) })
    const clips = store().timeline.clips
    store().select(clips.find((c) => c.outSec === 3)!.id)
    store().removeSelected()
    store().cardDuration('card', 2)
    expect(store().timeline.clips).toEqual(clips.filter((c) => c.outSec !== 3))
    expect(store().deleted).toBeNull()
  })

  it('waits while an export is reading the timeline', () => {
    open('a')
    store().select(store().timeline.clips[0].id)
    store().removeSelected()
    useEditorStore.setState({ status: 'exporting' })
    store().undoDelete()
    expect(store().timeline.clips).toHaveLength(0)
    useEditorStore.setState({ status: 'editing' })
    store().undoDelete()
    expect(store().timeline.clips).toHaveLength(1)
  })
})

describe('unsaved work', () => {
  it('starts with the first real edit, and an undone one does not count', () => {
    expect(unsaved()).toBe(false)
    open('a')
    expect(unsaved()).toBe(false)
    const id = store().timeline.clips[0].id
    store().select(id)
    store().removeSelected()
    expect(unsaved()).toBe(false)
    store().undoDelete()
    expect(unsaved()).toBe(false)
    store().trim(id, 'in', 2)
    expect(unsaved()).toBe(true)
  })

  it('counts a change of frame', () => {
    open('a')
    store().setFramePreset('portrait')
    expect(unsaved()).toBe(true)
  })
})
