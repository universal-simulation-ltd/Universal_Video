import { useMemo } from 'react'
import { useLanguage } from '@unisim/sdk'
import type { Key } from './de'
import type { Vars } from './message'
import { translate, translateText } from './translate'

export type { Key }

export function useT() {
  const { language } = useLanguage()
  return useMemo(() => ({
    /** A line written in the code: checked against the dictionaries. */
    t: (key: Key, vars?: Vars) => translate(language, key, vars),
    /** A line held as data (a plan's reason, an error message): as it is when unknown. */
    tr: (text: string) => translateText(language, text),
    /** For dates and numbers: the SDK's plain `en` means the device's own English. */
    locale: language === 'en' ? undefined : language,
    language,
  }), [language])
}
