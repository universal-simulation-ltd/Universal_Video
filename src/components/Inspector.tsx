import { clipDuration, clipSpan, type TransitionKind } from '@unisim/media'
import { DEFAULT_TRANSITION_SEC, sourceById } from '../lib/edit'
import { timecode } from '../lib/timecode'
import { selectSelectedClip, useEditorStore } from '../stores/editorStore'
import { useT } from '../i18n'

/**
 * The selected clip, in numbers.
 *
 * Dragging is how you edit; typing is how you edit *exactly*, and it is also
 * the only way any of this is reachable without a mouse. The fields write
 * through the same pure functions the handles do — there is no second code path
 * that could round differently.
 */
export default function Inspector() {
  const { t } = useT()
  const timeline = useEditorStore((s) => s.timeline)
  const clip = useEditorStore(selectSelectedClip)
  const trim = useEditorStore((s) => s.trim)
  const drag = useEditorStore((s) => s.drag)
  const audio = useEditorStore((s) => s.audio)
  const transition = useEditorStore((s) => s.transition)
  const cardDuration = useEditorStore((s) => s.cardDuration)
  const removeSelected = useEditorStore((s) => s.removeSelected)

  if (!clip) {
    return (
      // Nothing picked yet: an empty state, so the suite's Viewfinder box with
      // nothing in frame (BRANDING.md → Boxes, D), all four corners muted.
      <p className="u-box u-box--frame u-box--empty self-start px-5 py-6 text-[12.5px] text-slate-500 dark:text-slate-400">
        {t('Pick a clip on the timeline to trim it, mute it, or give it a transition.')}
      </p>
    )
  }

  const source = sourceById(timeline, clip.sourceId)
  const span = clipSpan(clip)

  return (
    <div className="space-y-4 self-start rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">{source?.name}</h2>
        <p className="text-[11.5px] tabular-nums text-slate-500 dark:text-slate-400">
          {t('on V{n}', { n: clip.track + 1 })} · {timecode(span.start)}–{timecode(span.end)} ·{' '}
          {t('{time} long', { time: timecode(clipDuration(clip)) })}
        </p>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <NumberField
          label={t('Starts at')}
          hint={t('seconds on the timeline')}
          value={clip.startSec}
          onChange={(v) => drag(clip.id, v, clip.track)}
        />
        <NumberField
          label={t('In point')}
          hint={t('seconds into the file')}
          value={clip.inSec}
          onChange={(v) => trim(clip.id, 'in', clip.startSec + (v - clip.inSec))}
        />
        <NumberField
          label={t('Out point')}
          hint={t('seconds into the file')}
          value={clip.outSec}
          onChange={(v) => trim(clip.id, 'out', clip.startSec + (v - clip.inSec))}
        />
      </div>

      {source?.kind === 'image' && (
        <NumberField
          label={t('Card length')}
          hint={t('how long this still stays on screen')}
          value={source.durationSec}
          onChange={(v) => cardDuration(source.id, v)}
        />
      )}

      <hr className="border-slate-100 dark:border-slate-800" />

      {/* The audio belongs to the clip, so it is edited here rather than on a
          lane of its own — there is nothing to select separately. */}
      <div className="space-y-2">
        <label className="flex items-center gap-2.5">
          <input
            type="checkbox"
            checked={clip.audio.enabled}
            disabled={source?.hasAudio === false}
            onChange={(e) => audio(clip.id, { enabled: e.target.checked })}
            className="h-4 w-4 accent-orange-600 disabled:opacity-40"
          />
          <span className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-200">
            {t('Keep this clip’s sound')}
          </span>
        </label>
        {source?.hasAudio === false ? (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">{t('This file has no audio track, so there is nothing to keep.')}</p>
        ) : (
          <label className="flex items-center gap-3">
            <span className="w-16 shrink-0 text-[10px] font-bold uppercase tracking-[0.09em] text-slate-500 dark:text-slate-400">
              {t('Volume')}
            </span>
            <input
              type="range"
              min={0}
              max={2}
              step={0.05}
              value={clip.audio.gain}
              aria-label={t('Volume of this clip')}
              aria-valuetext={`${Math.round(clip.audio.gain * 100)}%`}
              disabled={!clip.audio.enabled}
              onChange={(e) => audio(clip.id, { gain: Number(e.target.value) })}
              className="min-w-0 flex-1 accent-orange-600 disabled:opacity-40"
            />
            <span className="w-10 shrink-0 text-right text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
              {Math.round(clip.audio.gain * 100)}%
            </span>
          </label>
        )}
      </div>

      <hr className="border-slate-100 dark:border-slate-800" />

      <div className="grid gap-3 sm:grid-cols-2">
        <TransitionField
          label={t('Coming in')}
          kind={clip.transitionIn?.kind ?? null}
          durationSec={clip.transitionIn?.durationSec ?? DEFAULT_TRANSITION_SEC}
          onChange={(kind, seconds) => transition(clip.id, 'in', kind, seconds)}
        />
        <TransitionField
          label={t('Going out')}
          kind={clip.transitionOut?.kind ?? null}
          durationSec={clip.transitionOut?.durationSec ?? DEFAULT_TRANSITION_SEC}
          onChange={(kind, seconds) => transition(clip.id, 'out', kind, seconds)}
        />
      </div>
      <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
        {t('A crossfade coming in slides this clip back over the one before it, because a dissolve needs two pictures at once. The clips after it move with it, so the join doesn’t spring a gap. A fade needs nothing behind it; it goes to and from black.')}
      </p>

      <button
        type="button"
        onClick={removeSelected}
        className="u-btn u-btn--danger u-btn--sm"
      >
        <span className="u-btn__key" aria-hidden>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
          </svg>
        </span>
        {t('Delete this clip')}
      </button>
    </div>
  )
}

function TransitionField({
  label,
  kind,
  durationSec,
  onChange,
}: {
  label: string
  kind: TransitionKind | null
  durationSec: number
  onChange: (kind: TransitionKind | null, seconds: number) => void
}) {
  const { t } = useT()
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[10px] font-bold uppercase tracking-[0.09em] text-slate-500 dark:text-slate-400">{label}</span>
      <div className="flex gap-2">
        <select
          value={kind ?? 'none'}
          aria-label={t('{label} transition', { label })}
          onChange={(e) => {
            const next = e.target.value
            onChange(next === 'none' ? null : (next as TransitionKind), durationSec)
          }}
          className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12px] text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
        >
          <option value="none">{t('Straight cut')}</option>
          <option value="crossfade">{t('Crossfade')}</option>
          <option value="fade">{t('Fade to/from black')}</option>
        </select>
        <input
          type="number"
          min={0.1}
          max={10}
          step={0.1}
          value={round(durationSec)}
          aria-label={t('{label} transition length in seconds', { label })}
          disabled={kind === null}
          // An emptied box is someone about to type, not a request for 0 s.
          onChange={(e) => {
            if (e.target.value.trim() !== '') onChange(kind, Number(e.target.value))
          }}
          className="w-16 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12px] tabular-nums text-slate-900 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
        />
      </div>
    </div>
  )
}

function NumberField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string
  hint: string
  value: number
  onChange: (value: number) => void
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] font-bold uppercase tracking-[0.09em] text-slate-500 dark:text-slate-400">{label}</span>
      <input
        type="number"
        step={0.1}
        min={0}
        value={round(value)}
        aria-label={label}
        onChange={(e) => {
          // `Number('')` is 0: clearing the box to retype it used to move the
          // clip to the very start.
          if (e.target.value.trim() === '') return
          const next = window.Number(e.target.value)
          if (window.Number.isFinite(next)) onChange(next)
        }}
        className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12px] tabular-nums text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
      />
      <span className="text-[10px] text-slate-500 dark:text-slate-400">{hint}</span>
    </label>
  )
}

function round(n: number): number {
  return Math.round(n * 100) / 100
}
