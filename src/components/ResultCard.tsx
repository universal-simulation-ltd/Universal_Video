import { useEffect, useRef } from 'react'
import { formatBytes } from '@unisim/media'
import { selectRoute, useEditorStore } from '../stores/editorStore'
import { useT } from '../i18n'
import { rich } from '../i18n/rich'

/**
 * What came out, and where it went.
 *
 * There are three endings now rather than one, and the card has to be honest
 * about which it is showing:
 *
 *   1. **A file in the tab** — one movie, or a zip built in memory. The Save
 *      button hands it to the browser. This is what the card has always been.
 *   2. **A file on disk** — a batch streamed straight into a handle the user
 *      picked, so it is already saved and there is nothing left to offer. The
 *      pieces are listed by name and size, but not individually savable: they
 *      were released as they were written, which is the entire reason a batch
 *      too big for the tab is possible at all.
 *   3. **A partial batch** — an encode failed part-way and the archive holds
 *      the pieces that did land. Amber rather than green, with the missing ones
 *      named. The old behaviour here was to throw the whole batch away, which
 *      is a poor answer when four of five pieces are perfectly good files.
 */
export default function ResultCard() {
  const { t, tr } = useT()
  const result = useEditorStore((s) => s.result)
  const savedTo = useEditorStore((s) => s.savedTo)
  const partial = useEditorStore((s) => s.partial)
  const pieces = useEditorStore((s) => s.pieces)
  const plan = useEditorStore((s) => s.plan)
  const download = useEditorStore((s) => s.download)
  const downloadPiece = useEditorStore((s) => s.downloadPiece)
  const reset = useEditorStore((s) => s.reset)
  const route = useEditorStore(selectRoute)
  // Replaces the progress card that had the focus; move it to the outcome so
  // it is read out instead of being lost to <body>.
  const titleRef = useRef<HTMLParagraphElement>(null)
  const shown = Boolean(result || savedTo)
  useEffect(() => {
    if (shown) titleRef.current?.focus({ preventScroll: true })
  }, [shown])
  // ⚠️ Two things to check, not one. A streamed batch finishes with no `result`
  // at all — the bytes went to the file as they were made — so an early return
  // on `!result` alone would show nothing at the end of a successful export.
  if (!result && !savedTo) return null

  const size = result?.blob.size ?? savedTo?.bytes ?? 0
  const sourceBytes = plan?.sourceBytes ?? 0
  // "% smaller" is only an honest comparison when there was ONE thing to
  // compare with. Against a five-clip edit — or a zip of five files — it would
  // be arithmetic about nothing.
  const comparable = !pieces && route === 'compress' && sourceBytes > 0
  const saving = comparable ? 1 - size / sourceBytes : 0
  const predicted = plan?.estimate.bytes ?? 0
  // @unisim/media 0.7.2: the re-encode came out BIGGER than the original (a
  // software H.264 encoder can floor above a tiny source's rate), so the
  // original came back untouched. Said plainly — "about the same size" would
  // hide that nothing was re-encoded at all.
  const keptOriginal = Boolean(result?.keptOriginal) && comparable
  // Whether a piece can be saved on its own. False for a streamed batch, where
  // the blob is gone by design — see `BatchPiece.file`.
  const piecesInTab = pieces?.some((piece) => piece.file !== null) ?? false
  // What the key tab names: the file that came out, by its kind. A batch is
  // always a zip; one movie is whatever its name ends in (MP4, or the original
  // handed back untouched).
  const fileName = result?.name ?? savedTo?.name ?? ''
  const kind = pieces ? 'ZIP' : (fileName.match(/\.([a-z0-9]+)$/i)?.[1] ?? 'MP4').toUpperCase()

  const tone = partial
    ? {
        card: 'border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30',
        title: 'text-amber-900 dark:text-amber-100',
        body: 'text-amber-800 dark:text-amber-200',
        list: 'divide-amber-200 border-amber-200 dark:divide-amber-900 dark:border-amber-900',
        footer: 'text-amber-800/80 dark:text-amber-200/70',
      }
    : {
        card: 'border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/30',
        title: 'text-emerald-900 dark:text-emerald-100',
        body: 'text-emerald-800 dark:text-emerald-200',
        list: 'divide-emerald-200 border-emerald-200 dark:divide-emerald-900 dark:border-emerald-900',
        footer: 'text-emerald-800/80 dark:text-emerald-200/70',
      }

  return (
    // The outcome: a record carrying a value, so the suite's Key box
    // (BRANDING.md → Boxes, C). The tab stays neutral and names what it is;
    // green or amber stays on the card, and the title says it in words.
    <div className={`u-box u-box--key border px-5 pb-5 pt-6 ${tone.card}`}>
      <span className="u-box__key">{t('Result')} · {kind}</span>
      <p ref={titleRef} tabIndex={-1} className={`text-[15px] font-semibold outline-none ${tone.title}`}>
        {partial
          ? t('Stopped after {written} of {total}: the {written} that finished are saved', { written: partial.written, total: partial.total })
          : pieces
            ? t('Done: {n} separate videos', { n: pieces.length })
            : !comparable
              ? t('Done: your edit is written')
              : keptOriginal
                ? t('Done: your original is already as small as it gets')
                : saving > 0.02
                ? t('Done: {n}% smaller', { n: Math.round(saving * 100) })
                : saving < -0.02
                  ? t('Done, but {n}% bigger than the original', { n: Math.round(-saving * 100) })
                  : t('Done: about the same size')}
      </p>
      <p className={`mt-1 text-[12px] tabular-nums ${tone.body}`}>
        {comparable ? `${formatBytes(sourceBytes)} → ` : ''}
        {formatBytes(size)}
        {pieces && ` ${t('zipped')}`}
        {predicted > 0 && !partial && !keptOriginal && ` (${t('predicted {size}', { size: formatBytes(predicted) })})`}
      </p>
      {keptOriginal && (
        <p className={`mt-1.5 text-[12px] leading-relaxed ${tone.body}`}>
          {t('This browser’s encoder couldn’t make it any smaller (a re-encode came out bigger), so you’re getting your original back, untouched.')}
        </p>
      )}

      {/* Why it stopped, and what is not in the archive. A partial result that
          does not name the gap is worse than no result: the zip opens, four
          files are in it, and nothing says the fifth was ever meant to exist. */}
      {partial && (
        <div className={`mt-3 rounded-xl bg-white/70 px-3 py-2.5 text-[12px] leading-relaxed dark:bg-slate-900/60 ${tone.body}`}>
          <p>
            {t('Piece {index} of {total} could not be written: {reason}', { index: partial.written + 1, total: partial.total, reason: tr(partial.reason) })}
          </p>
          <p className="mt-1.5">
            {partial.missing.length === 1
              ? t('This piece is missing:')
              : t('These {n} pieces are missing:', { n: partial.missing.length })}{' '}
            <span className="font-medium">{partial.missing.join(', ')}</span>.{' '}
            {t('Everything before it is in the archive and is a complete file. Trimming or re-cutting the piece that stopped, then exporting again, is usually enough: the pieces you already have are unaffected.')}
          </p>
        </div>
      )}

      {/* The pieces, listed because a zip cannot answer "what is in it, and is
          it what I cut?" on its own. Where they are still in the tab each one
          saves individually too — wanting exactly one piece out of five is a
          normal thing to want, and "unzip it" is a poor answer when the file is
          right here. A streamed batch lists the same names without the button:
          those bytes went to the file and were let go. */}
      {pieces && pieces.length > 0 && (
        <ul className={`mt-4 divide-y rounded-xl border bg-white dark:bg-slate-900 ${tone.list}`}>
          {pieces.map((piece, index) => (
            <li key={piece.name} className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-[12px] text-slate-700 dark:text-slate-200" title={piece.name}>
                {piece.name}
              </span>
              <span className="shrink-0 text-[11.5px] tabular-nums text-slate-500 dark:text-slate-400">
                {formatBytes(piece.bytes)}
              </span>
              {piece.file && (
                <button
                  type="button"
                  onClick={() => downloadPiece(index)}
                  className="u-btn u-btn--quiet u-btn--sm shrink-0"
                >
                  {t('Save')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {result && (
          <button
            type="button"
            onClick={download}
            className="u-btn u-btn--primary"
          >
            <span className="u-btn__key" aria-hidden>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 4v12M7 11l5 5 5-5M5 20h14" />
              </svg>
            </span>
            {pieces ? t('Save all {n} as {name}', { n: pieces.length, name: result.name }) : t('Save {name}', { name: result.name })}
          </button>
        )}
        <button
          type="button"
          onClick={reset}
          className="u-btn"
        >
          {t('Start something else')}
        </button>
      </div>

      <p className={`mt-4 text-[11px] leading-relaxed ${tone.footer}`}>
        {savedTo ? (
          <>
            {rich(t('Saved as [{name}](file), where you chose to put it: each piece was written into it as it finished, so nothing was ever held in this tab waiting for the rest. Nothing left this device to get there.'), {
              file: () => <span className="font-medium">{savedTo.name}</span>,
            })}
          </>
        ) : piecesInTab || result ? (
          <>{t('The file is held in this tab until you save it or leave. Closing the tab is the delete button: there is nowhere else it could have gone.')}</>
        ) : null}
      </p>
    </div>
  )
}
