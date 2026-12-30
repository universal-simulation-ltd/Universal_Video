// The app's own words in the suite's eight languages. The key is the English,
// so English needs no file and a missing translation falls back to it. The
// knowledge base (src/knowledge) speaks the same eight.
import de, { type Key } from './de'
import es from './es'
import fr from './fr'
import it from './it'
import ptBR from './pt-BR'
import ptPT from './pt-PT'
import tr from './tr'
import { fill, recall, type Vars } from './message'

export const DICTS: Record<string, Record<Key, string>> = { de, es, fr, it, 'pt-BR': ptBR, 'pt-PT': ptPT, tr }

function dictFor(lang: string): Record<string, string> | undefined {
  return DICTS[lang] ?? DICTS[lang.split('-')[0]] ?? (lang.startsWith('pt') ? ptPT : undefined)
}

export function translate(lang: string, key: string, vars?: Vars): string {
  return fill(dictFor(lang)?.[key] ?? key, vars)
}

// Messages from @unisim/media arrive as finished English, some with a long dash
// the app's own words never use: `tidy` swaps it before the look-up, so the keys
// here have none and an English reader doesn't see one either.
const tidy = (text: string) => text.replace(/ \u2014 /g, ': ')

// The ones with a part that changes, matched back to their key.
const PATTERNS: Key[] = [
  'This browser wouldn’t encode AAC at {kbps} kbps: its encoder refuses some bitrates outright. Try 128 kbps.',
  'This browser wouldn’t encode AAC at any of {kbps} kbps: its encoder refuses some bitrates outright.',
  'This video’s codec ({codec}) has no configuration record this app understands: H.264 is what works today',
  'This video’s codec ({codec}) has no configuration record this converter understands: H.264 is what works today',
  '“{name}” is {codec}, which has no configuration record this app understands: H.264 is what works today',
  '“{name}” isn’t an image this browser can decode',
  '“{name}” has no video track in it',
  '“{name}” has an empty frame table, so there is nothing to cut from it',
  '“{name}” isn’t loaded any more: this app never uploads anything, so a file has to be re-picked after a reload',
  'A clip of “{name}” starts at {start}s but the source is only {length}s long, so it has no frames to show',
  'This edit uses {n} source files, and every one of them has to be held in memory at once: {size} before a frame is drawn, which is more than this device will hold. No export setting can change that. Render it in two halves and join them, or compress the sources first.',
  'This would produce about {size}, which this browser can\'t hold in one piece. {label} produces about {other}: that fits.',
  'This would produce about {size}, which this browser can\'t hold in one piece, and no frame size brings an edit this long far enough down. Render it in shorter sections and join them.',
]

const MATCHERS = PATTERNS.map((key) => {
  const names: string[] = []
  const source = key
    .split(/\{(\w+)\}/)
    .map((part, i) => {
      if (i % 2) { names.push(part); return '(.+?)' }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('')
  return { key, names, re: new RegExp(`^${source}$`) }
})

/** A line held as data (a plan's reason, an error message): as it is when unknown. */
export function translateText(lang: string, text: string): string {
  const dict = dictFor(lang)
  const built = recall(text)
  if (!built) text = tidy(text)
  if (!dict) return text
  if (dict[text] !== undefined) return dict[text]
  const deeper = (vars: Vars): Vars =>
    Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, typeof v === 'string' ? translateText(lang, v) : v]))
  if (built) {
    if ('parts' in built) return built.parts.map((part) => translateText(lang, part)).join(' ')
    return fill(dict[built.key] ?? built.key, deeper(built.vars))
  }
  for (const { key, names, re } of MATCHERS) {
    const hit = re.exec(text)
    if (!hit) continue
    // Not translated further: these are names, codecs and numbers.
    return fill(dict[key] ?? key, Object.fromEntries(names.map((n, i) => [n, hit[i + 1]])))
  }
  return text
}
