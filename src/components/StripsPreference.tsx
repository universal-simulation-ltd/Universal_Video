import { useContext } from 'react'
import { MENU, PreferencesThemeContext } from '@unisim/sdk'
import { usePrefsStore } from '../stores/prefsStore'
import { useT } from '../i18n'

/**
 * Universal Video's own row in Tune this app — the SDK draws the dialog, its
 * Language and Colour scheme rows, Reset to defaults and About; this is only
 * what is ours. Inline-styled from the SDK's menu palette so it matches the
 * rows around it in either colour scheme.
 *
 * Unticked (the default) shows frames and a sound wave on every clip; ticked
 * goes back to plain blocks. Worded as "Hide" because every tick box in the
 * suite starts unticked and this feature starts on.
 */

export default function StripsPreference() {
  const theme = useContext(PreferencesThemeContext)
  const { t } = useT()
  const hideStrips = usePrefsStore((s) => s.hideStrips)
  const set = usePrefsStore((s) => s.set)
  const p = MENU[theme === 'dark' ? 'dark' : 'light']

  return (
    <label
      data-testid="pref-hide-strips"
      style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 0', cursor: 'pointer' }}
    >
      <input
        type="checkbox"
        checked={hideStrips}
        onChange={(e) => set({ hideStrips: e.target.checked })}
        style={{ marginTop: 2, width: 16, height: 16, accentColor: '#ea580c', flexShrink: 0 }}
      />
      <span>
        <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: p.body }}>{t('Hide timeline thumbnails')}</span>
        <span style={{ display: 'block', marginTop: 2, fontSize: 12, lineHeight: 1.4, color: p.muted }}>{t('Clips show plain blocks instead of frames and a sound wave. Lighter on an older computer.')}</span>
      </span>
    </label>
  )
}
