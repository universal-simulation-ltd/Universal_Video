import { useEffect, useRef, useState } from 'react'
import { formatBytes, formatDuration, type MaxHeight, type VideoQuality } from '@unisim/media'
import {
  FRAME_PRESETS,
  MAX_FRAME_EDGE,
  MIN_CUSTOM_EDGE,
  customEdge,
  describeFrame,
  naturalFrame,
} from '../lib/frame'
import {
  selectFrameHeight,
  selectFrameWidth,
  selectRoute,
  selectSegmentCount,
  selectSeparateBlock,
  useEditorStore,
} from '../stores/editorStore'
import { useT, type Key } from '../i18n'

const HEIGHTS: { value: MaxHeight; label: Key | '1440p' | '480p' }[] = [
  { value: 'source', label: 'Keep original size' },
  { value: 2160, label: '4K (2160p)' },
  { value: 1440, label: '1440p' },
  { value: 1080, label: 'Full HD (1080p)' },
  { value: 720, label: 'HD (720p)' },
  { value: 480, label: '480p' },
]

const QUALITIES: { value: VideoQuality; label: Key; hint: Key }[] = [
  { value: 'small', label: 'Smaller', hint: 'The most shrink. Fine for sending and for the web.' },
  { value: 'balanced', label: 'Balanced', hint: 'The default. Noticeably smaller, still looks like the original.' },
  { value: 'high', label: 'Best', hint: 'Keeps the most detail. The biggest file of the three.' },
]

const AUDIO_BITRATES = [96, 128, 192, 256]

/**
 * The output settings, the prediction, and the button.
 *
 * §10.4 made visible, now for a timeline rather than a file: an out-of-memory
 * kill fires no `onerror` and rejects no promise, so the only defence is
 * deciding BEFORE the button is pressed. An edit is heavier than one file — the
 * exporter holds every source on the timeline at once — so the refusal counts
 * all of them (see `lib/memory.ts`) and the estimate is on the button.
 *
 * The button's own words change with what is on the timeline: one clip is
 * "Export this video", several is "Export this edit — N clips". It used to say
 * "Compress this video" for the single-clip case; it doesn't now, because
 * compressing is one of the things an export does (and the "% smaller" on the
 * second line says so when it applies) rather than what the button is for.
 */
export default function ExportPanel() {
  const { t, tr, language } = useT()
  const settings = useEditorStore((s) => s.settings)
  const update = useEditorStore((s) => s.updateSettings)
  const plan = useEditorStore((s) => s.plan)
  const accept = useEditorStore((s) => s.acceptAlternative)
  const supported = useEditorStore((s) => s.supported)
  const exportEdit = useEditorStore((s) => s.exportEdit)
  const blocked = useEditorStore((s) => s.blocked)
  const busy = useEditorStore((s) => s.status === 'exporting')
  const route = useEditorStore(selectRoute)
  const clips = useEditorStore((s) => s.timeline.clips.length)
  const sourceBytes = useEditorStore((s) => s.plan?.sourceBytes ?? 0)
  const mode = useEditorStore((s) => s.mode)
  const setMode = useEditorStore((s) => s.setMode)
  const separateBlock = useEditorStore(selectSeparateBlock)
  const pieceCount = useEditorStore(selectSegmentCount)
  const streamingZip = useEditorStore((s) => s.streamingZip)
  const frame = useEditorStore((s) => s.frame)
  const setFramePreset = useEditorStore((s) => s.setFramePreset)
  const setCustomFrame = useEditorStore((s) => s.setCustomFrame)
  // Derived outside the selector: `naturalFrame` builds a fresh object, and a
  // selector with no stable identity re-renders on every store touch.
  const timeline = useEditorStore((s) => s.timeline)
  const natural = naturalFrame(timeline)
  const frameWidth = useEditorStore(selectFrameWidth)
  const frameHeight = useEditorStore(selectFrameHeight)

  // Somebody who came in through the front door's Convert pill asked for THIS
  // panel, not for the editor in general — so it scrolls itself into view and
  // says so for a moment. The intent is cleared as soon as it has been
  // honoured: it answers "how did this file get opened", once, and a second
  // file opened later did not come in that way.
  //
  // ⚠️ The hooks are above the `if (!plan)` return on purpose. React counts
  // hooks per render, and this panel returns null before the timeline has been
  // planned — moving them below is a hooks-order crash on the first frame.
  const intent = useEditorStore((s) => s.intent)
  const setIntent = useEditorStore((s) => s.setIntent)
  const panelRef = useRef<HTMLDivElement>(null)
  const [announcing, setAnnouncing] = useState(false)
  useEffect(() => {
    if (intent !== 'convert') return
    setAnnouncing(true)
    panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setIntent(null)
  }, [intent, setIntent])
  // ⚠️ The beat is a SECOND effect, and it has to be. Put the `setTimeout` in
  // the one above and it cancels itself: clearing the intent changes that
  // effect's own dependency, React runs the cleanup, the pending timer dies,
  // and the re-run returns early because the intent is gone — leaving the panel
  // lit up for good.
  useEffect(() => {
    if (!announcing) return
    const t = setTimeout(() => setAnnouncing(false), 2600)
    return () => clearTimeout(t)
  }, [announcing])

  if (!plan) return null

  const quality = QUALITIES.find((q) => q.value === settings.quality)
  const refused = plan.verdict === 'refuse'
  const stopped = refused || supported === false || busy
  // "% smaller" only means something when there is one source to compare with —
  // and one file to compare it against. A zip of five pieces is not "38% of the
  // original" in any sense a reader would take the right meaning from.
  const saving =
    mode === 'one' && route === 'compress' && sourceBytes > 0 ? 1 - plan.estimate.bytes / sourceBytes : 0
  // A save dialog is coming, and the button says so with the usual ellipsis. One
  // piece is not a batch — there is nothing to release between pieces — so it
  // takes the ordinary in-tab path and gets no dialog, matching the guard in
  // `exportEdit` and the one in `planTimelineExport`.
  const streams = mode === 'separate' && streamingZip && pieceCount > 1

  return (
    <div className="space-y-3" ref={panelRef}>
      <div
        className={`space-y-5 rounded-2xl border bg-white p-5 transition-shadow dark:bg-slate-900 ${
          announcing
            ? 'border-orange-400 shadow-[0_0_0_4px_rgba(249,115,22,0.18)] dark:border-orange-500'
            : 'border-slate-200 dark:border-slate-800'
        }`}
      >
        {/* ── WHAT COMES OUT ──────────────────────────────────────────────────
            First, because it changes what every control under it applies to and
            what the button at the bottom means.

            This is the ENTIRE "export each cut separately" feature's UI. There
            is deliberately no split-point editor, no segment list and no second
            screen: the cuts are already on the timeline, and the timeline is
            already the list of pieces. All that was missing was somewhere to
            say "don't join them back up". Everything below this line — frame,
            quality, resolution, sound — is unchanged and applies to every
            piece, which is what keeps a five-file export as simple to set up as
            a one-file one. */}
        <Field label={t('What comes out')}>
          <div className="u-tabs grid w-full grid-cols-2">
            <ModeButton
              selected={mode === 'one'}
              disabled={busy}
              onClick={() => setMode('one')}
              label={t('One video')}
            />
            <ModeButton
              selected={mode === 'separate'}
              // Not offered when the timeline has no order to be written out
              // in — genuinely simultaneous clips, or an overlap the handover
              // rule cannot describe. A dissolve is fine: it goes in the piece
              // it starts in (`segmentsOf`). The reason is right underneath —
              // a control that greys out without saying why is
              // indistinguishable from a broken one.
              disabled={busy || separateBlock !== null}
              onClick={() => setMode('separate')}
              label={separateBlock ? t('Separate files') : t('Separate files: {n}', { n: pieceCount })}
            />
          </div>
          {/* ⚠️ The two browsers get two different sentences because they get
              two different experiences, and the difference is worth a line: one
              opens a save dialog before it starts and can then export a batch of
              any length, the other builds the zip in the tab and is bounded by
              what the tab holds. Saying "they come down together as one .zip" on
              Chrome would be describing a download that no longer happens. */}
          <p className="text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
            {mode === 'separate'
              ? streams
                ? t('Every cut becomes its own MP4, {n} of them. You’ll be asked where to put the .zip first, and each piece is written into it as it finishes, so none of them waits in this tab for the rest.', { n: pieceCount })
                : t('Every cut becomes its own MP4 ({n} of them), and they come down together as one .zip.', { n: pieceCount })
              : separateBlock
                ? tr(separateBlock)
                : t('The {n} clips are joined into a single MP4.', { n: clips })}
          </p>
        </Field>

        <hr className="border-slate-100 dark:border-slate-800" />

        {/* The shape of the MOVIE, so it belongs with the output settings and
            not in the clip inspector — a frame is not a property of a clip. */}
        <Field label={t('Output frame')}>
          <select
            value={frame.preset}
            disabled={busy}
            aria-label={t('Output frame')}
            onChange={(e) => setFramePreset(e.target.value as typeof frame.preset)}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            {FRAME_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.id === 'source' && natural.width > 0
                  ? `${tr(preset.label)} (${describeFrame(natural)})`
                  : tr(preset.label)}
              </option>
            ))}
          </select>

          {frame.preset === 'custom' && (
            <div className="flex items-center gap-2">
              <EvenSizeField
                label={t('Frame width')}
                value={frame.custom.width}
                disabled={busy}
                onCommit={(width) => setCustomFrame({ width })}
              />
              <span className="text-[12px] text-slate-500 dark:text-slate-400">×</span>
              <EvenSizeField
                label={t('Frame height')}
                value={frame.custom.height}
                disabled={busy}
                onCommit={(height) => setCustomFrame({ height })}
              />
            </div>
          )}

          <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
            {t('The movie is written at {width}×{height}. Anything that isn’t this shape is centred in it and the rest filled black: nothing is cropped and nothing is stretched.', {
              width: frameWidth,
              height: frameHeight,
            })}
            {frame.preset === 'custom' &&
              ` ${t('Both edges are rounded to even numbers, from {min} to {max}, because H.264 codes in 16×16 macroblocks.', { min: MIN_CUSTOM_EDGE, max: MAX_FRAME_EDGE })}`}
          </p>
        </Field>

        <hr className="border-slate-100 dark:border-slate-800" />

        <Field label={t('How small')}>
          <div className="u-tabs grid w-full grid-cols-3">
            {QUALITIES.map((q) => (
              <button
                key={q.value}
                type="button"
                disabled={busy}
                aria-pressed={settings.quality === q.value}
                onClick={() => update({ quality: q.value })}
                className="u-tab justify-center disabled:opacity-50"
              >
                {t(q.label)}
              </button>
            ))}
          </div>
          <p className="text-[11.5px] text-slate-500 dark:text-slate-400">{quality && t(quality.hint)}</p>
        </Field>

        <Field label={t('Resolution')}>
          <select
            value={String(settings.maxHeight)}
            disabled={busy}
            aria-label={t('Resolution')}
            onChange={(e) => {
              const raw = e.target.value
              update({ maxHeight: (raw === 'source' ? 'source' : Number(raw)) as MaxHeight })
            }}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            {HEIGHTS.map((h) => (
              <option key={String(h.value)} value={String(h.value)}>{tr(h.label)}</option>
            ))}
          </select>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {t('Names the shorter edge, so a clip filmed upright stays upright. Never scaled up.')}
          </p>
        </Field>

        <hr className="border-slate-100 dark:border-slate-800" />

        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={settings.keepAudio}
            disabled={busy}
            onChange={(e) => update({ keepAudio: e.target.checked })}
            className="mt-0.5 h-4 w-4 shrink-0 accent-orange-600 disabled:opacity-50"
          />
          <span className="min-w-0">
            <span className="block text-[13px] font-semibold text-slate-800 dark:text-slate-200">
              {t('Keep the sound')}
            </span>
            <span className="block text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
              {t('Off writes a silent file. Individual clips can be muted on the timeline; this switch is the whole export.')}
            </span>
          </span>
        </label>

        {settings.keepAudio && (
          <Field label={t('Sound quality (kbps)')}>
            <div className="u-tabs grid w-full grid-cols-4">
              {AUDIO_BITRATES.map((b) => (
                <button
                  key={b}
                  type="button"
                  disabled={busy}
                  aria-pressed={settings.audioBitrateKbps === b}
                  onClick={() => update({ audioBitrateKbps: b })}
                  className="u-tab justify-center px-2 tabular-nums disabled:opacity-50"
                >
                  {b}
                </button>
              ))}
            </div>
          </Field>
        )}
      </div>

      {plan.verdict !== 'ok' && (
        <div
          role={refused ? 'alert' : 'status'}
          className={`rounded-2xl px-5 py-4 text-[12.5px] leading-relaxed ${
            refused
              ? 'bg-red-50 text-red-900 dark:bg-red-950/40 dark:text-red-200'
              : 'bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
          }`}
        >
          <p className="font-semibold">
            {refused ? t('This one won’t fit in a browser tab') : t('This is close to what a browser tab can hold')}
          </p>
          <p className="mt-1">{tr(plan.detail)}</p>
          {plan.alternative && (
            <button
              type="button"
              onClick={accept}
              className="u-btn u-btn--sm mt-3"
            >
              {t('Use {label}', {
                // Lower case only reads right in English; German keeps its capitals.
                label: language.startsWith('en') ? plan.alternative.label.toLowerCase() : tr(plan.alternative.label),
              })}
            </button>
          )}
        </div>
      )}

      {blocked && (
        <div role="alert" className="rounded-2xl bg-amber-50 px-5 py-4 text-[12.5px] leading-relaxed text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <p className="font-semibold">{t('This edit can’t be written out yet')}</p>
          <p className="mt-1">{tr(blocked)}</p>
        </div>
      )}

      <button
        type="button"
        onClick={() => void exportEdit()}
        disabled={stopped || (mode === 'separate' && separateBlock !== null)}
        className="u-btn u-btn--primary w-full justify-start whitespace-normal text-left"
      >
        <span className="u-btn__key" aria-hidden>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 4v12M7 11l5 5 5-5M5 20h14" />
          </svg>
        </span>
        <span className="min-w-0 flex-1 py-3">
        <span className="block text-[15px] font-semibold">
          {refused || supported === false
            ? t('Can’t export this here')
            : mode === 'separate'
              // The ellipsis is the usual promise that a dialog comes next, and
              // it appears only where one actually will — a save picker landing
              // unannounced on a button that just said "Export" is a small
              // unpleasant surprise, and one character removes it.
              ? `${t('Export {n} separate videos (.zip)', { n: pieceCount })}${streams ? '…' : ''}`
              : route === 'compress'
                ? t('Export this video')
                // One clip can reach this now: a reframe is a letterbox, and only
                // the renderer can letterbox, so "1 clips" became reachable the
                // moment the frame control shipped.
                : clips === 1
                  ? t('Export this edit: 1 clip')
                  : t('Export this edit: {n} clips', { n: clips })}
        </span>
        <span className="mt-0.5 block text-[12px] tabular-nums opacity-90">
          {/* The estimate lives ON the button, because a number the user has to
              go and find is a number they press past. */}
          {/* The DURATION comes off the plan, not off the timeline. In separate
              files a gap left by a deleted clip is not exported at all, while a
              joined movie writes it as black — so the two modes really are
              different lengths, and the plan is the one place that knows. */}
          {t('About {size}', { size: formatBytes(plan.estimate.bytes) })} · {plan.estimate.width}×{plan.estimate.height} ·{' '}
          {formatDuration(plan.estimate.seconds)}
          {!stopped && saving > 0.02 && ` · ${t('{n}% smaller', { n: Math.round(saving * 100) })}`}
          {!stopped && saving < -0.02 && ` · ${t('{n}% BIGGER than the original', { n: Math.round(-saving * 100) })}`}
        </span>
        </span>
      </button>
    </div>
  )
}

/**
 * A width or a height for the custom frame.
 *
 * ⚠️ **An odd number must be unreachable.** `checkTimeline()` in `@unisim/media`
 * refuses an odd edge before it starts, so a field that could produce one is a
 * field that walks the user into a refusal at the moment they press Export.
 * Rounding is done on COMMIT rather than per keystroke, though: rounding as you
 * type turns "1" — the first character of 1920 — into "2" and makes the box
 * impossible to type into. So the draft is free text, blur or Enter commits it
 * through `customEdge()`, and the box then shows the even number that was
 * actually taken rather than what was typed.
 */
function EvenSizeField({
  label,
  value,
  disabled,
  onCommit,
}: {
  label: string
  value: number
  disabled: boolean
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState(String(value))

  // The store is the truth: a value changed anywhere else (a reset, a preset
  // switch, or the rounding above) has to show up here.
  useEffect(() => setDraft(String(value)), [value])

  const commit = () => {
    const parsed = Number(draft)
    // An empty box, or something that isn't a positive number, puts the last
    // good value back rather than clamping — clearing a field to retype it is
    // the commonest thing anyone does to one, and answering that with "16" is
    // an edit the user did not ask for. Everything else goes through
    // `customEdge()`, which is where the even-number guarantee lives.
    const next = draft.trim() !== '' && Number.isFinite(parsed) && parsed > 0 ? customEdge(parsed) : value
    setDraft(String(next))
    onCommit(next)
  }

  return (
    <input
      type="number"
      min={MIN_CUSTOM_EDGE}
      max={MAX_FRAME_EDGE}
      step={2}
      value={draft}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        }
      }}
      className="w-24 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12px] tabular-nums text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
    />
  )
}

/** One of the two "what comes out" pills. */
function ModeButton({
  selected,
  disabled,
  onClick,
  label,
}: {
  selected: boolean
  disabled: boolean
  onClick: () => void
  label: string
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={selected}
      onClick={onClick}
      className="u-tab justify-center disabled:cursor-not-allowed disabled:opacity-50"
    >
      {label}
    </button>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[10px] font-bold uppercase tracking-[0.09em] text-slate-500 dark:text-slate-400">{label}</span>
      {children}
    </div>
  )
}
