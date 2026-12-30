// Offers back an edit that a crash or a reload cut short. What is kept, and why
// only this tab is offered it: lib/unfinished.ts.
import { useEffect, useMemo } from 'react'
import { isPracticing, useUnfinishedWork } from '@unisim/sdk'
import { useEditorStore } from '../stores/editorStore'
import { hasUnsavedEdit } from '../lib/unsaved'
import {
  adoptFiles, clearOldFiles, dropFiles, dropFilesOf, readFiles, takeCopy, type UnfinishedEdit as Edit,
} from '../lib/unfinished'
import { useT } from '../i18n'
import { say } from '../i18n/message'

export default function UnfinishedEdit({ className }: { className: string }) {
  const { t, locale } = useT()
  const timeline = useEditorStore((s) => s.timeline)
  const safe = useEditorStore((s) => s.safeTimeline)
  const settings = useEditorStore((s) => s.settings)
  const frame = useEditorStore((s) => s.frame)
  const mode = useEditorStore((s) => s.mode)
  const status = useEditorStore((s) => s.status)
  const unsaved = useMemo(() => hasUnsavedEdit(timeline, safe), [timeline, safe])
  const version = useMemo(() => ({ timeline, settings, frame, mode }), [timeline, settings, frame, mode])

  const offer = useUnfinishedWork<Edit>({
    app: 'video',
    unsaved,
    version,
    snapshot: () => {
      const s = useEditorStore.getState()
      return takeCopy({ timeline: s.timeline, settings: s.settings, frame: s.frame, mode: s.mode }, s.assets)
    },
    thisTab: true,
  })

  useEffect(() => { if (!isPracticing()) void clearOldFiles() }, [])
  // Exported, undone or started over: nothing left to lose.
  useEffect(() => {
    if (!unsaved) return
    return () => {
      const s = useEditorStore.getState()
      if (!hasUnsavedEdit(s.timeline, s.safeTimeline)) dropFiles()
    }
  }, [unsaved])

  // A file just opened is not unsaved work yet, but putting an edit back over it would still take it away.
  if (!offer || status !== 'empty') return null

  const discard = () => {
    dropFilesOf(offer.value)
    offer.dismiss()
  }
  const restore = async () => {
    const files = await readFiles(offer.value).catch(() => null)
    if (!files) {
      discard()
      useEditorStore.setState({ error: say('The videos in that edit are no longer in this browser, so it can’t be restored.') })
      return
    }
    await useEditorStore.getState().restoreEdit(offer.value, files, async () => {
      if (!(await offer.restore())) return false
      adoptFiles(offer.value, files)
      return true
    })
  }
  const when = offer.savedAt.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <div className={className}>
      <div role="status" className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
        <span>{t('There’s an unfinished edit from {when}.', { when })}</span>
        <span className="flex gap-1">
          <button type="button" className="u-btn" onClick={() => void restore()}>{t('Restore')}</button>
          <button type="button" className="u-btn u-btn--quiet" onClick={discard}>{t('Discard')}</button>
        </span>
      </div>
    </div>
  )
}
