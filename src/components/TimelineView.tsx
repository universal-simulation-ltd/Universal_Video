import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { clipDuration, clipSpan, timelineDuration, type Clip } from '@unisim/media'
import { sourceById, trackCount } from '../lib/edit'
import { snapStart, toleranceSecFor } from '../lib/snap'
import { timecode } from '../lib/timecode'
import { contentWidthFor } from '../lib/zoom'
import { drawWindow } from '../lib/strips/layout'
import { strips } from '../lib/strips/service'
import { selectPxPerSec, useEditorStore } from '../stores/editorStore'
import { usePrefsStore } from '../stores/prefsStore'
import { useStripWindow } from '../stores/stripWindowStore'
import { FilmStrip, Waveform } from './ClipStrips'
import { useT } from '../i18n'

/**
 * The timeline: a ruler, and every clip drawn as a video lane and an audio lane
 * inside ONE box.
 *
 * The two lanes are a presentation choice and nothing more — there is a single
 * `Clip` behind them (see `lib/edit.ts`), which is why a cut cannot separate
 * the picture from the sound and why the audio lane has no handles of its own.
 * Drawing them as two rectangles inside one border, with one selection ring
 * around both, is the honest picture of that: linked, because they are one
 * thing.
 *
 * V1 is at the BOTTOM and higher tracks stack above it, matching the contract's
 * `track: 0` and matching every other editor: what is higher covers what is
 * lower.
 *
 * The whole thing is drawn to the PLAYER'S SCRUB BAR's width, not to some fixed
 * pixels per second: the scroll viewport below is the content box of this card,
 * which is the content box of the player's card, which is exactly what the
 * scrub bar spans now that it has a row to itself. It is measured rather than
 * assumed, and `lib/zoom.ts` turns that width into pixels per second. At fit
 * the movie spans it exactly, so the needle at `t` sits at `t / duration` of
 * the width — the same place the scrub knob is for the same `t`.
 *
 * ⚠️ **It used to be the PICTURE's box** (`selectPictureWidth`, capped at 720,
 * centred, narrower still for an upright frame), which was an earlier answer to
 * the same complaint — "the player needle should match the same position in the
 * video" — and it aligned the timeline with the one part of the player that is
 * NOT a time axis. The scrub bar kept its own, wider ruler, so the knob and the
 * needle still disagreed, and a 9:16 clip was edited in a 304px timeline under
 * a full-width scrub. Owner asked again, with a picture, on 2026-08-25.
 *
 * The picture is still capped and centred — that is `lib/layout.ts`, and it is
 * about the picture. Nothing about the timeline is derived from it any more.
 */

const TRACK_H = 62
const TRACK_GAP = 6
const RULER_H = 26

export default function TimelineView() {
  const { t } = useT()
  const timeline = useEditorStore((s) => s.timeline)
  const pxPerSec = useEditorStore(selectPxPerSec)
  const zoomFactor = useEditorStore((s) => s.zoomFactor)
  const viewportPx = useEditorStore((s) => s.viewportPx)
  const setViewport = useEditorStore((s) => s.setViewport)
  const seek = useEditorStore((s) => s.seek)
  const setPlaying = useEditorStore((s) => s.setPlaying)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<HTMLDivElement>(null)
  const hideStrips = usePrefsStore((s) => s.hideStrips)
  const setStripWindow = useStripWindow((s) => s.set)

  const duration = timelineDuration(timeline)
  // One empty track above the highest in use, so "drag it up to a new track" is
  // a place you can actually drop on rather than a rule you have to know.
  const rows = trackCount(timeline) + 1
  const width = contentWidthFor(viewportPx, duration, zoomFactor)
  const height = rows * TRACK_H + (rows - 1) * TRACK_GAP

  // Measured, not assumed: the box is capped at the picture's width but
  // narrower on a small window, and a fit that was computed from the cap would
  // be wrong by exactly the difference.
  useLayoutEffect(() => {
    const el = viewRef.current
    if (!el) return
    setViewport(el.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setViewport(entry.contentRect.width))
    observer.observe(el)
    return () => observer.disconnect()
  }, [setViewport])

  // The strips draw only near the screen. The window is quantised to whole
  // screenfuls (see `drawWindow`), so the needle scrolling the box during
  // playback re-draws them once per screen rather than once per frame.
  useEffect(() => {
    const el = viewRef.current
    if (!el) return
    const update = () => setStripWindow(drawWindow(el.scrollLeft, el.clientWidth))
    update()
    el.addEventListener('scroll', update, { passive: true })
    return () => el.removeEventListener('scroll', update)
  }, [setStripWindow, viewportPx])

  // Thumbnails and peaks are cached by FILE: when no clip uses a file any more
  // (its last clip deleted, or Start again), every frame of it is closed and
  // its jobs cancelled. Subscribed rather than rendered from, so playback
  // never re-renders this component. The fallback's hidden <video> stands down
  // while the movie plays, for the same reason the preview's decoders matter more.
  useEffect(() => {
    const live = () => {
      const { timeline, assets } = useEditorStore.getState()
      return new Set(timeline.clips.map((c) => assets[c.sourceId]?.file).filter((f): f is File => !!f))
    }
    strips.prune(live())
    strips.setPaused(useEditorStore.getState().playing)
    const unsubscribe = useEditorStore.subscribe((state, prev) => {
      if (state.timeline !== prev.timeline || state.assets !== prev.assets) strips.prune(live())
      if (state.playing !== prev.playing) strips.setPaused(state.playing)
    })
    return () => {
      unsubscribe()
      strips.prune(live())
    }
  }, [])

  // Turned off in Tune this app: give every bitmap and job back now, not later.
  useEffect(() => {
    if (hideStrips) strips.clear()
  }, [hideStrips])

  // Zoom about the PLAYHEAD: keep the frame under the needle where it is on
  // screen. Anchoring on the left edge instead would throw you somewhere else
  // in the movie on every press — the difference between zooming in on a cut
  // and losing it.
  const lastPxPerSecRef = useRef(pxPerSec)
  useLayoutEffect(() => {
    const el = viewRef.current
    const before = lastPxPerSecRef.current
    lastPxPerSecRef.current = pxPerSec
    if (!el || before === pxPerSec) return
    // Read the playhead rather than subscribing to it: this component must not
    // re-render while the movie plays (see `Playhead` below).
    const at = useEditorStore.getState().playheadSec
    const wasAt = at * before - el.scrollLeft
    // If the needle was off-screen, pull it to the nearest edge rather than
    // preserving an offset nobody could see.
    const keep = Math.min(Math.max(wasAt, 0), el.clientWidth)
    el.scrollLeft = at * pxPerSec - keep
  }, [pxPerSec])

  return (
    <section
      data-testid="timeline"
      aria-label={t('Timeline')}
      className="rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900"
    >
      {/* ⚠️ The full content width of the card, which is exactly what the
          player's scrub bar is — the two are the same movie and have to be
          measured against the same ruler, or the knob at half way and the
          needle at half way are in different places.

          It used to be the PICTURE's box instead (capped at 720, narrower for
          an upright frame, centred), which answered an older version of the
          same ask by aligning the timeline with the thing that is not a time
          axis. A 9:16 clip got a 304px timeline to edit in while the scrub
          above it was the full width of the window.

          Scrolling lives here, on the box, not on the section. */}
      <div ref={viewRef} className="w-full overflow-x-auto">
        <div
          ref={surfaceRef}
          data-testid="timeline-surface"
          data-px-per-sec={pxPerSec.toFixed(4)}
          data-zoom={zoomFactor.toFixed(3)}
          className="relative"
          style={{ width }}
        >
          <Ruler
            duration={duration}
            pxPerSec={pxPerSec}
            width={width}
            onSeek={(sec) => {
              setPlaying(false)
              seek(sec)
            }}
          />

          <div className="relative mt-1" style={{ height }}>
            {Array.from({ length: rows }, (_, i) => {
              const track = rows - 1 - i
              return (
                <div
                  key={track}
                  data-testid="track"
                  data-track={track}
                  className="absolute left-0 right-0 rounded-lg border border-dashed border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950/40"
                  style={{ top: i * (TRACK_H + TRACK_GAP), height: TRACK_H }}
                >
                  <span className="pointer-events-none absolute left-1 top-1 text-[9px] font-bold uppercase tracking-[0.08em] text-slate-500 dark:text-slate-400">
                    V{track + 1}
                  </span>
                </div>
              )
            })}

            {timeline.clips.map((clip) => (
              <ClipBlock
                key={clip.id}
                clip={clip}
                rows={rows}
                pxPerSec={pxPerSec}
                surfaceRef={surfaceRef}
                showStrips={!hideStrips}
              />
            ))}
          </div>

          <Playhead pxPerSec={pxPerSec} height={height + RULER_H + 4} viewRef={viewRef} />
        </div>
      </div>
    </section>
  )
}

function Ruler({
  duration,
  pxPerSec,
  width,
  onSeek,
}: {
  duration: number
  pxPerSec: number
  width: number
  onSeek: (sec: number) => void
}) {
  const step = tickStep(pxPerSec)
  const ticks: number[] = []
  for (let t = 0; t <= duration + step; t += step) ticks.push(Number(t.toFixed(3)))

  // `overflow-hidden` below is load-bearing: the loop above deliberately runs one
  // tick PAST the end, and a tick allowed to overflow makes the box scrollable at
  // fit — a timeline that can scroll at fit is a timeline that stops lining up
  // with the picture.
  return (
    <div
      role="presentation"
      onPointerDown={(e) => {
        const rect = e.currentTarget.getBoundingClientRect()
        onSeek(Math.max(0, (e.clientX - rect.left) / pxPerSec))
      }}
      className="relative cursor-pointer select-none overflow-hidden border-b border-slate-200 dark:border-slate-800"
      style={{ height: RULER_H, width }}
    >
      {ticks.map((t) => (
        <div key={t} className="absolute bottom-0 top-0" style={{ left: t * pxPerSec }}>
          <div className="absolute bottom-0 h-2 w-px bg-slate-300 dark:bg-slate-700" />
          <span className="absolute bottom-2.5 left-1 text-[9.5px] tabular-nums text-slate-500 dark:text-slate-400">
            {timecode(t, step < 1 ? 1 : 0)}
          </span>
        </div>
      ))}
    </div>
  )
}

/** Its own component so the playhead can move at 60 fps without redrawing the clips. */
function Playhead({
  pxPerSec,
  height,
  viewRef,
}: {
  pxPerSec: number
  height: number
  viewRef: RefObject<HTMLDivElement>
}) {
  const playheadSec = useEditorStore((s) => s.playheadSec)
  const left = playheadSec * pxPerSec

  // Zoomed in, the movie is wider than the box, and a needle you cannot see is
  // no better than no needle: scroll to follow it. This lives here rather than
  // in TimelineView because this is the one component that re-renders per frame
  // — putting it in the parent would redraw every clip at 60 fps.
  useEffect(() => {
    const el = viewRef.current
    // "Scrollable" needs a couple of pixels of slack: `scrollWidth` is a whole
    // number, and this needle is 2 px wide sitting ON the last instant, so a
    // surface that fits exactly still reports a hair of overflow. Without the
    // slack the last frame of every movie scrolls itself 2 px out of line with
    // the picture — measured, not theoretical. Zooming in adds `TRAIL_PX`, so
    // real scrolling is never this close a call.
    if (!el || el.scrollWidth <= el.clientWidth + 2) return
    const margin = 32
    if (left < el.scrollLeft + margin) el.scrollLeft = left - margin
    else if (left > el.scrollLeft + el.clientWidth - margin) el.scrollLeft = left - el.clientWidth + margin
  }, [left, viewRef])

  return (
    <div
      data-testid="playhead"
      data-sec={playheadSec.toFixed(3)}
      className="pointer-events-none absolute top-0 z-20 w-0.5 bg-orange-600"
      style={{ left, height }}
    />
  )
}

/**
 * How far the pointer has to travel, in pixels, before a press becomes a drag.
 * Without it a click that wobbles by a pixel moves or trims the clip by a few
 * milliseconds, which is an edit nobody made. A finger wobbles more.
 */
const DRAG_START_PX = 4
const DRAG_START_TOUCH_PX = 8

interface DragState {
  kind: 'move' | 'in' | 'out'
  pointerX: number
  pointerY: number
  startSec: number
  track: number
  /** Set once it has gone far enough to be a drag, and never unset. */
  started: boolean
  /** The edge being trimmed and the scale, both as the press found them. */
  edgeSec: number
  pxPerSec: number
  /** What a trim goes back to if the browser takes the finger to scroll. */
  before: Pick<ReturnType<typeof useEditorStore.getState>, 'timeline' | 'deleted'>
}

function ClipBlock({
  clip,
  rows,
  pxPerSec,
  surfaceRef,
  showStrips,
}: {
  clip: Clip
  rows: number
  pxPerSec: number
  surfaceRef: RefObject<HTMLDivElement>
  showStrips: boolean
}) {
  const { t } = useT()
  const timeline = useEditorStore((s) => s.timeline)
  const file = useEditorStore((s) => s.assets[clip.sourceId]?.file)
  const selected = useEditorStore((s) => s.selectedClipId === clip.id)
  const select = useEditorStore((s) => s.select)
  const drag = useEditorStore((s) => s.drag)
  const trim = useEditorStore((s) => s.trim)
  const cancelTrim = useEditorStore((s) => s.cancelTrim)
  const [dragState, setDragState] = useState<DragState | null>(null)
  const [preview, setPreview] = useState<{ startSec: number; track: number } | null>(null)
  // Where the magnet is holding, for the guide line. Null while free.
  const [snappedAt, setSnappedAt] = useState<number | null>(null)

  const source = sourceById(timeline, clip.sourceId)
  const span = clipSpan(clip)
  const shownStart = preview?.startSec ?? clip.startSec
  const shownTrack = preview?.track ?? clip.track
  const rowIndex = rows - 1 - shownTrack

  const onPointerDown = (kind: DragState['kind']) => (e: PointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    select(clip.id)
    setDragState({ kind, pointerX: e.clientX, pointerY: e.clientY, startSec: clip.startSec, track: clip.track, started: false, edgeSec: kind === 'out' ? span.end : span.start, pxPerSec, before: useEditorStore.getState() })
  }

  const onPointerMove = (e: PointerEvent) => {
    if (!dragState) return
    if (!dragState.started) {
      const across = Math.abs(e.clientX - dragState.pointerX)
      const down = Math.abs(e.clientY - dragState.pointerY)
      // A finger scrolling the page from a trim handle goes mostly up or down,
      // and must not cut the clip (or cost an Undo): a trim starts sideways.
      if (dragState.kind !== 'move' && e.pointerType === 'touch' && down >= across) return
      const travelled = dragState.kind === 'move' ? Math.hypot(across, down) : across
      if (travelled <= (e.pointerType === 'touch' ? DRAG_START_TOUCH_PX : DRAG_START_PX)) return
      setDragState({ ...dragState, started: true })
    }
    if (dragState.kind === 'move') {
      const dx = (e.clientX - dragState.pointerX) / pxPerSec
      const rect = surfaceRef.current?.getBoundingClientRect()
      // Which lane is the pointer over? Rows are drawn top-down with V1 last,
      // so the arithmetic is inverted deliberately.
      const y = rect ? e.clientY - rect.top - RULER_H - 4 : 0
      const row = Math.max(0, Math.min(rows - 1, Math.floor(y / (TRACK_H + TRACK_GAP))))
      // ⚠️ The magnet runs on the PREVIEW, not only on the drop. Snapping
      // silently at the moment the pointer comes up would move the clip
      // somewhere the user never saw it — the whole value of a magnet is that
      // you watch it take hold and stop fighting for the last two pixels.
      //
      // Alt suspends it, which is the convention everywhere else and the only
      // way to deliberately place a clip 40 ms off its neighbour.
      const tolerance = e.altKey ? 0 : toleranceSecFor(pxPerSec)
      // Read, not subscribed: a subscription re-rendered every clip on every
      // frame of playback for a number only a drag ever looks at.
      const snap = snapStart(timeline, clip, dragState.startSec + dx, tolerance, useEditorStore.getState().playheadSec)
      setPreview({ startSec: snap.startSec, track: rows - 1 - row })
      setSnappedAt(snap.atSec)
      return
    }
    // Trimming is applied live: it is clamped and idempotent, so there is
    // nothing to be gained by waiting for the pointer to come up.
    // ⚠️ Measured at the scale the press found. A shorter clip makes the timeline
    // refit, so reading the time under the pointer ran away: 30 px cut 1.5 s.
    trim(clip.id, dragState.kind, dragState.edgeSec + (e.clientX - dragState.pointerX) / dragState.pxPerSec)
  }

  const onPointerUp = () => {
    // The preview is already snapped, so this commits exactly what was on
    // screen. Nothing re-snaps here — a second, differently-parameterised snap
    // at drop time is how a clip lands somewhere the user did not see.
    if (dragState?.kind === 'move' && preview) drag(clip.id, preview.startSec, preview.track)
    endDrag()
  }

  // The browser took the finger to scroll the page, so the clip goes back
  // rather than landing part-way. A move was only a preview; a trim is live.
  const onPointerCancel = () => {
    if (dragState?.started && dragState.kind !== 'move') cancelTrim(dragState.before)
    endDrag()
  }

  const endDrag = () => {
    setDragState(null)
    setPreview(null)
    setSnappedAt(null)
  }

  // ⚠️ Arrow keys are deliberately NOT snapped. They are the fine-placement
  // tool — the way OUT of a magnet — and a 0.1 s step that sometimes moves a
  // clip 0.4 s because something was in reach is a control that cannot be
  // predicted. Drag to snap, nudge to place exactly.
  const nudge = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 1 : 0.1
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      drag(clip.id, clip.startSec + (e.key === 'ArrowLeft' ? -step : step), clip.track)
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      drag(clip.id, clip.startSec, clip.track + (e.key === 'ArrowUp' ? 1 : -1))
    }
  }

  const name = source?.name ?? t('clip')
  const strip = showStrips && source && file
  const wave = strip && source.hasAudio && clip.audio.enabled

  return (
    <>
      {/* The guide is PORTALLED into the timeline surface, because it has to
          span every track and this component is nested inside one of them. The
          surface is `position: relative`, which is what `Playhead` relies on
          too — the line is drawn the same way, in the same box. */}
      {snappedAt !== null &&
        surfaceRef.current &&
        createPortal(
          <div
            data-testid="snap-guide"
            data-at={snappedAt.toFixed(3)}
            aria-hidden
            className="pointer-events-none absolute top-0 z-20 w-px bg-orange-500"
            style={{ left: snappedAt * pxPerSec, height: rows * (TRACK_H + TRACK_GAP) + RULER_H + 4 }}
          />,
          surfaceRef.current,
        )}
    <div
      data-testid="clip"
      data-clip-id={clip.id}
      data-track={clip.track}
      data-start={clip.startSec.toFixed(3)}
      data-end={span.end.toFixed(3)}
      data-in={clip.inSec.toFixed(3)}
      data-out={clip.outSec.toFixed(3)}
      data-audio={clip.audio.enabled ? 'on' : 'off'}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      className={`absolute z-10 overflow-hidden rounded-lg border-2 shadow-sm ${
        selected
          ? 'border-orange-500 ring-2 ring-orange-300 dark:ring-orange-500/40'
          : 'border-slate-300 dark:border-slate-700'
      } ${dragState ? 'opacity-80' : ''}`}
      style={{
        left: shownStart * pxPerSec,
        width: Math.max(6, clipDuration(clip) * pxPerSec),
        top: rowIndex * (TRACK_H + TRACK_GAP) + 2,
        height: TRACK_H - 4,
      }}
    >
      {/* ONE unit: the video lane and the audio lane share this box, this
          border and this selection ring, because they share a `Clip`. */}
      <button
        type="button"
        data-clip=""
        aria-pressed={selected}
        onPointerDown={onPointerDown('move')}
        onKeyDown={nudge}
        onClick={() => select(clip.id)}
        aria-label={t('{name}, {from} to {to}, track {n}', { name, from: timecode(span.start), to: timecode(span.end), n: clip.track + 1 })}
        className="block h-full w-full cursor-grab text-left active:cursor-grabbing"
      >
        <span
          data-testid="video-lane"
          className="relative flex h-[34px] items-center gap-1 overflow-hidden bg-orange-100 px-2 text-[10.5px] font-semibold text-orange-950 dark:bg-orange-900/50 dark:text-orange-50"
        >
          {strip && (
            <FilmStrip clip={clip} source={source} file={file} leftPx={shownStart * pxPerSec} pxPerSec={pxPerSec} />
          )}
          {clip.transitionIn && <Chevron title={t(clip.transitionIn.kind === 'fade' ? 'fade in' : 'crossfade in')} strip={!!strip} />}
          {/* Over the pictures, the name sits on its own tint so it reads
              against any frame. */}
          <span
            className={`relative min-w-0 truncate ${
              strip ? 'rounded bg-orange-50/85 px-1 leading-4 dark:bg-slate-950/70' : 'flex-1'
            }`}
          >
            {name}
          </span>
          {strip && <span className="flex-1" />}
          {clip.transitionOut && <Chevron title={t(clip.transitionOut.kind === 'fade' ? 'fade out' : 'crossfade out')} flipped strip={!!strip} />}
        </span>
        <span
          data-testid="audio-lane"
          className={`relative flex h-[20px] items-center overflow-hidden whitespace-nowrap border-t border-orange-200/70 px-2 text-[9.5px] tabular-nums dark:border-orange-900 ${
            clip.audio.enabled
              ? 'bg-sky-100 text-sky-900 dark:bg-sky-900/50 dark:text-sky-100'
              : 'bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500'
          }`}
        >
          {wave && <Waveform clip={clip} file={file} leftPx={shownStart * pxPerSec} pxPerSec={pxPerSec} />}
          <span className="relative">
            {clip.audio.enabled
              ? `${t('sound')} · ${timecode(span.start, 1)}–${timecode(span.end, 1)}`
              : source?.hasAudio === false
                ? t('no sound in this file')
                : t('muted')}
          </span>
        </span>
      </button>

      <Handle side="in" clipId={clip.id} label={t('Trim the start of {name}', { name })} onPointerDown={onPointerDown('in')} />
      <Handle side="out" clipId={clip.id} label={t('Trim the end of {name}', { name })} onPointerDown={onPointerDown('out')} />
    </div>
    </>
  )
}

function Handle({
  side,
  clipId,
  label,
  onPointerDown,
}: {
  side: 'in' | 'out'
  /** The handle's OWN clip. Reading the selection instead trimmed whichever
   *  clip was selected when you tabbed to another clip's handle. */
  clipId: string
  label: string
  onPointerDown: (e: PointerEvent) => void
}) {
  const trim = useEditorStore((s) => s.trim)
  const timeline = useEditorStore((s) => s.timeline)

  return (
    <button
      type="button"
      aria-label={label}
      data-testid={`trim-${side}`}
      onPointerDown={onPointerDown}
      onKeyDown={(e) => {
        // The keyboard path is not a courtesy: a handle you can only reach with
        // a mouse cannot be used with a trackpad at 4 px per second either.
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        const clip = timeline.clips.find((c) => c.id === clipId)
        if (!clip) return
        const step = (e.shiftKey ? 1 : 0.1) * (e.key === 'ArrowLeft' ? -1 : 1)
        const at = side === 'in' ? clip.startSec + step : clipSpan(clip).end + step
        trim(clip.id, side, at)
      }}
      className={`absolute top-0 z-10 h-full w-2 cursor-ew-resize touch-pan-y bg-orange-500/0 hover:bg-orange-500/60 focus-visible:bg-orange-500/70 ${
        side === 'in' ? 'left-0' : 'right-0'
      }`}
    />
  )
}

function Chevron({ title, flipped, strip }: { title: string; flipped?: boolean; strip?: boolean }) {
  return (
    <svg
      viewBox="0 0 8 8"
      aria-hidden="true"
      className={`relative h-2.5 w-2.5 shrink-0 fill-current ${strip ? 'text-white opacity-90 drop-shadow' : 'opacity-70'} ${
        flipped ? 'rotate-180' : ''
      }`}
    >
      <title>{title}</title>
      <path d="M0 8 L8 0 L8 8 Z" />
    </svg>
  )
}

/** A tick every 60-odd pixels, at a spacing a person would actually write down. */
function tickStep(pxPerSec: number): number {
  const candidates = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600]
  return candidates.find((c) => c * pxPerSec >= 60) ?? 600
}
