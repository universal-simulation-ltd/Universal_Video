import { describe, expect, it } from 'vitest'
import de from './de'
import { joined, say } from './message'
import { DICTS, translate, translateText } from './translate'

const keys = Object.keys(de).sort()
/** The {placeholders}, **marks** and [link](names) a line carries. */
const shape = (text: string) => ({
  vars: [...new Set(text.match(/\{\w+\}/g) ?? [])].sort(),
  links: (text.match(/\]\([\w-]+\)/g) ?? []).sort(),
  strong: (text.match(/\*\*/g) ?? []).length,
  emphasis: (text.match(/(?<!\*)\*(?!\*)/g) ?? []).length,
  keys: (text.match(/`/g) ?? []).length,
})

describe('the dictionaries', () => {
  it('cover the suite’s seven languages besides English', () => {
    expect(Object.keys(DICTS).sort()).toEqual(['de', 'es', 'fr', 'it', 'pt-BR', 'pt-PT', 'tr'])
  })

  for (const [lang, dict] of Object.entries(DICTS)) {
    it(`${lang} has exactly the English keys, placeholders and marks, with no long dashes`, () => {
      expect(Object.keys(dict).sort()).toEqual(keys)
      for (const [english, text] of Object.entries(dict)) {
        expect(text.trim(), english).not.toBe('')
        expect(shape(text), english).toEqual(shape(english))
        expect(text, english).not.toMatch(/\u2014| \u2013 /)
        expect(english).not.toMatch(/\u2014| \u2013 /)
      }
    })
  }
})

describe('translating', () => {
  it('leaves English as written', () => {
    expect(translate('en', 'Cut at {time}', { time: '0:12.4' })).toBe('Cut at 0:12.4')
    expect(translateText('en', say('{name} couldn’t be read', { name: 'a.mp4' }))).toBe('a.mp4 couldn’t be read')
  })

  it('says a line built elsewhere in the reader’s language, parts and all', () => {
    const size = say('The original size')
    const label = say('{size} at {quality} quality', { size, quality: say('Best') })
    expect(translateText('de', label)).toBe('Originalgröße in Qualität „Beste“')
    const both = joined([say('The export failed'), say('{name} couldn’t be read', { name: 'a.mp4' })])
    expect(translateText('de', both)).toBe('Der Export ist fehlgeschlagen a.mp4 konnte nicht gelesen werden')
  })

  it('matches a message from @unisim/media that names a file', () => {
    expect(translateText('de', '“a.mp4” has no video track in it')).toBe('„a.mp4“ enthält keine Videospur')
  })

  it('swaps the long dash in a message from @unisim/media, in English too', () => {
    const text = 'That trim window doesn’t contain any frames \u2014 widen it or check the times'
    expect(translateText('en', text)).toBe('That trim window doesn’t contain any frames: widen it or check the times')
    expect(translateText('de', text)).not.toBe(translateText('en', text))
    const named = '“a.mp4” isn’t loaded any more \u2014 this app never uploads anything, so a file has to be re-picked after a reload'
    expect(translateText('de', named)).toContain('„a.mp4“')
    expect(translateText('de', named)).not.toContain('any more')
  })

  it('leaves an unknown message as it is', () => {
    expect(translateText('de', 'Something from the browser')).toBe('Something from the browser')
  })
})
