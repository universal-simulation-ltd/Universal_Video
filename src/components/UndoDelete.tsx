import { useEffect, useRef } from 'react'
import { phoneListCopy, useLanguage, useUndo } from '@unisim/sdk'
import { useEditorStore, type DeletedClip } from '../stores/editorStore'

/**
 * "Clip deleted", with Undo, for six seconds. The countdown is the SDK's
 * `useUndo`; what comes back, and whether it still can, is the store's
 * `deleted`. Ctrl+Z / ⌘Z does the same and outlasts the toast.
 *
 * Mounted beside the page rather than in the editor: deleting the last clip
 * swaps the editor for the front door, and the Undo has to outlast that.
 */

const COPY: Record<string, string> = {
  en: 'Clip deleted',
  fr: 'Clip supprimé',
  es: 'Clip eliminado',
  it: 'Clip eliminata',
  de: 'Clip gelöscht',
  'pt-BR': 'Clipe excluído',
  'pt-PT': 'Clipe eliminado',
  tr: 'Klip silindi',
}

export default function UndoDelete() {
  const { language } = useLanguage()
  const deleted = useEditorStore((s) => s.deleted)
  const busy = useEditorStore((s) => s.status === 'exporting' || s.status === 'reading')
  const undoDelete = useEditorStore((s) => s.undoDelete)
  const undo = useUndo<DeletedClip>(() => undoDelete())
  const live = useRef(undo)
  live.current = undo

  useEffect(() => {
    if (deleted) live.current.deleted(deleted)
    else live.current.dismiss()
  }, [deleted])

  if (!undo.item || undo.item !== deleted || busy) return null
  return (
    <div
      role="status"
      data-testid="undo-delete"
      // Above the suite's bar, which sits at the foot of the screen on a phone.
      className="fixed left-1/2 z-40 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-2xl bg-slate-900 px-4 py-2.5 text-[15px] text-white shadow-xl dark:bg-slate-100 dark:text-slate-950"
      style={{ bottom: 'calc(1rem + max(var(--u-bar-bottom, 0px), env(safe-area-inset-bottom, 0px)))' }}
    >
      <span className="min-w-0 truncate">{COPY[language] ?? COPY[language.split('-')[0]] ?? COPY.en}</span>
      <button
        type="button"
        onClick={() => void undo.undo()}
        aria-keyshortcuts="Control+Z Meta+Z"
        className="min-h-[36px] shrink-0 px-1 font-semibold text-orange-400 dark:text-orange-700"
      >
        {phoneListCopy(language).undo}
      </button>
    </div>
  )
}
