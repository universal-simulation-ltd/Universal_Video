import { useEffect, useState } from 'react'
import { DropRing, UniversalAppsNavBar, UpdateNotice, useKeepAwake, useLeaveWarning, type AboutAppConfig } from '@unisim/sdk'
// Generated — `npm run credits` after any dependency change. Never edit it by
// hand: it is read off the installed tree, so a hand-kept list drifts from the
// lockfile the first time anyone upgrades anything, and a credits list naming a
// package we removed is worse than no list at all.
import credits from './generated/credits.json'
// No <UsageTracker />: signing in unlocks nothing in this app (there is no
// account feature, nothing saved online), so there is nothing an account's
// activity page needs to hear about. If one is ever added, no event may carry a
// filename, a duration, a resolution or a byte count: this app's whole claim is
// that we never see the file.
import AppMenu from './components/Header/AppMenu'
import ProductLogo from './components/Header/ProductLogo'
import Landing from './components/Landing'
import SourceBin from './components/SourceBin'
import Player from './components/Player'
import Toolbar from './components/Toolbar'
import UnfinishedEdit from './components/UnfinishedEdit'
import TimelineView from './components/TimelineView'
import Inspector from './components/Inspector'
import ExportPanel from './components/ExportPanel'
import Progress from './components/Progress'
import ResultCard from './components/ResultCard'
import MoreInfo from './components/MoreInfo'
import StripsPreference from './components/StripsPreference'
import UndoDelete from './components/UndoDelete'
import { takeHandoff } from './lib/handoff'
import { NAVIGATED, currentRoute, type Route } from './lib/route'
import { hasUnsavedEdit } from './lib/unsaved'
import { useEditorStore } from './stores/editorStore'
import { useThemeStore } from './stores/themeStore'
import { usePrefsStore } from './stores/prefsStore'
import { KNOWLEDGE_BASE } from './knowledge'
import { useT } from './i18n'
import { rich } from './i18n/rich'

// The single page container. The navbar (via the SDK's `contentClassName`), the
// page body and the footer all share it, so the suite switcher lines up with
// the left edge of the page content — and the profile/changelog cluster with
// its right edge — at every breakpoint.
//
// Without this the navbar falls back to the SDK's standalone default: a fixed
// 1280px row with the profile cluster pinned 12px off the VIEWPORT edge. At
// 1440px that put the bar at 80–1360 over content at 208–1232, overhanging it
// by ~128px on each side. Universal PDF and Images are the pattern this copies.
export const CONTAINER = 'mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8'

const REPO_URL = 'https://github.com/universal-simulation-ltd/Universal_Video'

// "About this app". Since SDK 0.161 the SDK draws the row at the foot of "Tune
// this app" and opens its own AboutAppDialog; it used to be the Advanced
// section at the bottom of AppMenu.
const ABOUT: AboutAppConfig = {
  repo:    REPO_URL,
  proof:   `${REPO_URL}/blob/main/PRIVACY.md`,
  subject: 'Your video',
  version: __APP_VERSION__,
  credits,
  noticesHref: `${REPO_URL}/blob/main/THIRD-PARTY-NOTICES.md`,
}

/**
 * One screen. The editor IS the app.
 *
 * There is no "compress mode" and no "edit mode" to choose between: a dropped
 * file becomes a clip on a timeline, and making it smaller is exporting a
 * timeline with one clip on it. That is why the fast path stayed fast — one
 * drag, one click.
 *
 * The COPY was re-pointed on 2026-08-13 (owner): clipping, cutting and changing
 * the frame is what this is for, and compressing is something it also does. The
 * old headline — "Compress a video without uploading it" — was the search
 * phrase the app was founded on and now lives in the meta description instead;
 * see the comment in `index.html` before putting it back at the top.
 */
/**
 * The one genuinely indeterminate wait in this app.
 *
 * It used to be a bare sentence; the ring is the suite's shared one (SDK
 * `DropRing`), small and in `busy`, so "something is happening" looks the same
 * here as it does in Universal Compress.
 *
 * Takes `show` rather than being called conditionally because it appears in
 * BOTH branches of the front-door/editor split below — reading a header happens
 * on arrival and again every time a clip is added mid-edit.
 */
function Reading({ show }: { show: boolean }) {
  const { t } = useT()
  if (!show) return null
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-4 text-[13px] text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
      <DropRing size={34} motion="busy" aria-hidden />
      <span>{t('Reading the file’s header…')}</span>
    </div>
  )
}

/**
 * The app's two pages.
 *
 * `popstate` covers the back and forward buttons; `NAVIGATED` covers our own
 * `pushState`, which does not fire `popstate` — miss either one and the URL and
 * the screen disagree, which is worse than having no routing at all.
 */
function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => currentRoute())
  useEffect(() => {
    const sync = () => setRoute(currentRoute())
    window.addEventListener('popstate', sync)
    window.addEventListener(NAVIGATED, sync)
    return () => {
      window.removeEventListener('popstate', sync)
      window.removeEventListener(NAVIGATED, sync)
    }
  }, [])
  return route
}

export default function App() {
  const { t, tr } = useT()
  const route = useRoute()
  const status = useEditorStore((s) => s.status)
  const error = useEditorStore((s) => s.error)
  const clips = useEditorStore((s) => s.timeline.clips.length)
  const checkSupport = useEditorStore((s) => s.checkSupport)
  const cut = useEditorStore((s) => s.cut)
  const removeSelected = useEditorStore((s) => s.removeSelected)
  const undo = useEditorStore((s) => s.undo)
  const redo = useEditorStore((s) => s.redo)
  const setPlaying = useEditorStore((s) => s.setPlaying)
  const playing = useEditorStore((s) => s.playing)
  const theme = useThemeStore((s) => s.effective)
  const resetPrefs = usePrefsStore((s) => s.reset)

  // A recording sent over from Universal Recorder.
  useEffect(() => {
    const url = new URL(window.location.href)
    if (url.searchParams.get('from') !== 'recorder') return
    url.searchParams.delete('from')
    window.history.replaceState(window.history.state, '', url)
    void takeHandoff().then((file) => {
      if (file) void useEditorStore.getState().addFiles([file])
    })
  }, [])

  // Probe H.264 encode support once, on arrival, so a Firefox visitor is told
  // before they pick a file rather than after waiting through one.
  useEffect(() => {
    void checkSupport()
  }, [checkSupport])

  // Closing the tab is the end of an edit, so the browser asks first: while
  // there is unsaved work, or an export is still running. Read from the store
  // at the moment of leaving, so no edit has to re-render the page for it.
  useLeaveWarning(() => {
    const { timeline, safeTimeline, status: now } = useEditorStore.getState()
    return now === 'exporting' || hasUnsavedEdit(timeline, safeTimeline)
  })

  // A long export outlasts the screen's own timer, and a device that goes to
  // sleep stops encoding.
  useKeepAwake(status === 'exporting')

  // The three keys every editor has. Deliberately ignored while the focus is in
  // a field, or typing "3" into the out-point box would delete a clip.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Not while reading the spec sheet: space is "scroll down" on a page of
      // prose, and a hidden editor quietly toggling playback under it is a
      // sound with no visible cause.
      if (route !== 'editor') return
      const el = e.target as HTMLElement | null
      // Ctrl+Z / ⌘Z steps back through the edits; with Shift (or Ctrl+Y) forward
      // again. A box being typed in keeps its own undo; a slider or a tick box
      // has none, so it doesn't stop this.
      const letter = e.key.toLowerCase()
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (letter === 'z' || (letter === 'y' && !e.shiftKey))) {
        const typing = el?.isContentEditable || el?.matches?.('textarea, input:not([type=range], [type=checkbox], [type=radio], [type=file])')
        if (typing) return
        const forward = letter === 'y' || e.shiftKey
        const { past, future } = useEditorStore.getState()
        if (!(forward ? future : past).length) return
        e.preventDefault()
        if (forward) redo()
        else undo()
        return
      }
      if (el && (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable)) return
      // ⌘C / Ctrl+C is "copy" and ⌘⌫ is "delete a word" — neither may cut or
      // delete a clip on the way past.
      if (e.metaKey || e.ctrlKey || e.altKey) return
      // The toolbar's buttons are disabled mid-export; the keys must be too,
      // or C and Delete edit a timeline the encoder is still reading.
      if (status === 'exporting') return
      if (e.key === 'c' || e.key === 'C') cut()
      if (e.key === 'Delete' || e.key === 'Backspace') removeSelected()
      if (e.key === ' ') {
        // Space on a focused button or link is how a keyboard user presses
        // it. Only a timeline clip (and the page itself) hands Space to the
        // player, as every editor does.
        if (el && el.closest('button, a, summary, [role="menuitem"]') && !el.closest('[data-clip]')) return
        e.preventDefault()
        setPlaying(!playing)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [cut, removeSelected, undo, redo, setPlaying, playing, route, status])

  const editing = clips > 0

  return (
    <div className="flex min-h-screen flex-col bg-slate-100 dark:bg-slate-950">
      {/* No `productHomeHref`, deliberately. With it
          set, the SDK wraps the logo and the product name in one home `<a>`,
          and `SuiteSwitcher`'s wrapper skips any click landing on an `<a>` or a
          `<button>` so a child link can still navigate. The result was that the
          app name opened the switcher on HOVER and navigated on CLICK — which
          on a touch screen, where there is no hover at all, meant the switcher
          could not be reached from the identity by any gesture, and a tap
          reloaded the page instead. Mid-edit that reload takes the timeline
          with it, and this app is one screen, so "home" was never anywhere
          else. Without the prop the SDK makes the identity itself the switcher
          trigger: hover opens it on the desktop and a tap toggles it on a phone.

          This app used to wrap `productLogo` in its own focusable
          `SwitcherHandle`, because dropping the home `<a>` had removed the only
          focusable node in the cluster and taken the Tab key away with it. That
          is no longer ours to do: SDK 0.103.0 generalised exactly that
          workaround into the no-`productHomeHref` branch — same `role="button"`
          span, same `tabIndex`, same Enter/Space re-dispatch, same
          "Switch product" label — after finding PDF and QR had the same hole.
          Keeping ours as well put TWO elements with that one accessible name on
          the page: a screen reader read it twice, and the e2e spec's strict-mode
          locator matched both and failed. */}
      <UniversalAppsNavBar
        // Signed in, the bar says whose it is: "Bradley’s Videos" ("James’ Videos",
        // "My Videos" with no name), and Tune this app gets the account area (James, 2026-11-10 rollout).
        // The account box is Tune this app ▸ Your Universal ID (Call me, App name — "Your …" or the
        // product's own name — email, the hub, Sign out), as BlackBook and PDF; no greeting in the bar
        // (James, 2026-10-30: "make this style the global rule").
        accountInTune
        personalTitle={(name) => (name ? t(/s$/i.test(name.trim()) ? '{name}’ Videos' : '{name}’s Videos', { name }) : t('My Videos'))}
        contentClassName={CONTAINER}
        product="video"
        productLogo={<ProductLogo />}
        actions={<AppMenu />}
        actionsLabel={t('Video')}
        // Actions ▸ Advanced ▸ Knowledge base (SDK 0.163.0): this app's own
        // articles, bundled from ./knowledge so they read offline.
        knowledgeBase={KNOWLEDGE_BASE}
        about={ABOUT}
        // The RESOLVED theme. Until 2026-09-14 the bar was never told it, so in
        // dark mode the whole bar and its dropdown stayed white over a dark
        // page — the only app with dark mode where that was so.
        theme={theme}
        // App preferences' Colour scheme row: this app's override of the
        // Global preference (absent = follow global). Replaces the Appearance
        // rows AppMenu used to carry.
        themeStore={useThemeStore}
        // Tune this app: the app's own rows (thumbnails and waveforms on the
        // timeline), and its part of Reset to defaults.
        appPreferences={<StripsPreference />}
        onResetDefaults={resetPrefs}
        suiteSwitcherIconSrc={`${import.meta.env.BASE_URL}unisim-icon.png`}
      />

      {/* Renders nothing until this tab is genuinely running superseded code.
          See the SDK's useAppUpdate: an autoUpdate PWA hands the new worker
          control but leaves the running page on its old JavaScript. */}
      {/* ⚠️ `empty:hidden` is load-bearing, not tidiness. UpdateNotice renders
          null unless this tab is genuinely running superseded code — which is
          almost always — so the `pt-4` sat there permanently as a dead ~16px
          band between the nav bar's bottom stroke and the page content. The
          owner spotted it on the phone (2026-08-30) and was right that the
          bar's own border is the separator. React puts no whitespace text
          nodes between JSX children, so with the notice gone the div genuinely
          matches `:empty` and collapses, padding and all; when a notice does
          render, the padding comes back. */}
      <div className={`${CONTAINER} pt-4 empty:hidden`}>
        <UpdateNotice />
      </div>
      <UnfinishedEdit className={CONTAINER} />

      {/* The front door is CENTRED in what is left of the window, the way
          Universal PDF's is: it is one card and a drawing, and pinned to the
          top of a tall screen it sits in a pool of empty page. The editor is
          not — it is taller than the viewport and starts at the top. */}
      <main
        className={`${CONTAINER} flex-1 py-8 ${editing && route === 'editor' ? '' : 'flex flex-col justify-center'}`}
      >
        {/* ⚠️ The editor is UNMOUNTED on the info page, and that is safe only
            because the timeline lives in the store rather than in component
            state — the `File` handles and object URLs are held by
            `editorStore`, so coming back finds the edit exactly as it was. If
            anything about the edit ever moves into a component, this becomes a
            silent way to lose somebody's work. */}
        {route === 'more-info' ? (
          <MoreInfo />
        ) : (
        <>
        {/* The headline sits in the front door's right-hand column while there
            is a front door, and only comes back out to full width once the
            editor is on screen — where there is no column to put it in. It is
            the same `<h1>` either way, and the same words: the app has one, and
            it is what the page is about. */}
        {editing && (
          <header className="mb-8">
            {/* What the app is FOR, in the order it is for it: clip, cut, resize
                — and smaller as one of the things that happens on the way out.
                The old headline was the search phrase verbatim and has moved to
                the meta description; see index.html before reordering these. */}
            <h1 className="text-2xl font-semibold text-slate-900 sm:text-3xl dark:text-slate-100">
              {t('Clip, cut and resize a video without uploading it')}
            </h1>
          </header>
        )}

        <div className="space-y-4">
          {error && (
            <div role="alert" className="rounded-2xl bg-red-50 px-5 py-4 text-[12.5px] leading-relaxed text-red-900 dark:bg-red-950/40 dark:text-red-200">
              <p className="font-semibold">{t('That didn’t work')}</p>
              <p className="mt-1">{tr(error)}</p>
            </div>
          )}

          {/* The front door lives in `Landing.tsx` — the drawing, the
              headline, and the one card that holds the circle, the recents,
              the one-click path and More options. It is Universal PDF's shape
              on purpose (owner, 2026-08-24), which is also where the `<h1>`
              went and why `Honesty` is no longer up here: it still renders
              under the EDITOR, below. */}
          {!editing ? (
            <>
              <Landing />
              <Reading show={status === 'reading'} />
            </>
          ) : (
            <>
              <Reading show={status === 'reading'} />
              <Player />
              <Toolbar />
              <TimelineView />
              <div className="grid gap-4 lg:grid-cols-2">
                <Inspector />
                <div className="space-y-4">
                  <SourceBin />
                  {status === 'exporting' ? <Progress /> : status === 'done' ? <ResultCard /> : <ExportPanel />}
                </div>
              </div>
            </>
          )}
        </div>
        </>
        )}
      </main>

      <UndoDelete />

      <footer className="border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className={`${CONTAINER} flex flex-row items-center gap-3 py-4 text-xs text-slate-500 sm:gap-4 dark:text-slate-400`}>
          <span>
            {rich(t('With [love](heart) from [UNISIM.co.uk](site)'), {
              heart: (love) => (
                <>
                  <span aria-hidden="true" className="text-orange-600 dark:text-orange-400">&hearts;</span>
                  <span className="sr-only">{love}</span>
                </>
              ),
              site: (name) => (
                <a href="https://www.unisim.co.uk" target="_blank" rel="noreferrer" className="text-slate-700 underline-offset-2 hover:text-orange-700 hover:underline dark:text-slate-300 dark:hover:text-orange-400">
                  {name}
                </a>
              ),
            })}
          </span>
          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
            aria-label={t('Universal Video on GitHub')}
            title={t('View source on GitHub')}
            className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-slate-600 transition-colors hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5" aria-hidden="true">
              <path d="M12 .5C5.65.5.5 5.65.5 12.02c0 5.09 3.29 9.4 7.86 10.92.57.1.78-.25.78-.55 0-.27-.01-1-.02-1.96-3.2.69-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.7 1.25 3.36.95.1-.74.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.18 1.18.92-.26 1.91-.39 2.89-.39.98 0 1.97.13 2.89.39 2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.18 1.82 1.18 3.08 0 4.42-2.69 5.39-5.26 5.68.41.35.77 1.05.77 2.12 0 1.53-.01 2.76-.01 3.14 0 .3.21.66.79.55 4.57-1.52 7.86-5.83 7.86-10.92C23.5 5.65 18.35.5 12 .5z" />
            </svg>
            <span className="hidden sm:inline">GitHub</span>
          </a>
        </div>
      </footer>
    </div>
  )
}
