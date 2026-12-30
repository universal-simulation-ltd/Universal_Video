// Universal Apps speak to people informally in German (du) and Spanish (tú)
// (James, 2026-12-23). This fails when Sie/Ihr or usted creeps back into the
// app's own words: its screens, its phone strings, its guides, its iOS prompts.
// Plain JavaScript, outside src: this repo has no Node types for tsc to read.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Not address: "Sie/Ihr" here is she, it or they, and "su/le" is his, its or their.
const ALLOWED = {
  de: [],
  es: [
    'conserva toda su imagen', // the clip
  ],
}

// Where a sentence can begin: a string's own start, a line's, or after . ! ? : and any opening mark.
const START = /(?:^|[\n'"`„“«(¿¡•]|[.!?:…]\s|[-–]\s|\}\s)[\s*'"„“«(¿¡]*$/

/** German: "Sie/Ihr" inside a sentence is always formal. At its start it may be
 *  "she/they", so there a plural verb or an "Ihr…" counts, and the real ones are in ALLOWED. */
function formalGerman(text) {
  const hits = []
  for (const m of text.matchAll(/(?<![\p{L}])(Sie|Ihnen|Ihr|Ihre[mnrs]?)(?![\p{L}])(?:\s+([\p{L}]+))?/gu)) {
    const starts = START.test(text.slice(Math.max(0, m.index - 12), m.index))
    if (starts && m[1] === 'Sie' && !/(en|sind|ern|eln)$/.test(m[2] ?? '')) continue
    hits.push({ phrase: m[0], at: m.index, end: m.index + m[0].length })
  }
  return hits
}

// The usted form of the verbs guides and buttons use. Each is also "that he/it …",
// so most count only where an instruction can stand.
const ORDERS =
  'abra acepte acerque active actualice añada ajuste apague arrastre asegure baje borre busque cambie cargue cierre compare comparta compruebe conecte configure confirme conserve consulte convierta copie corte cree deje desactive descargue desconecte deslice desmarque edite elimine empiece encienda escriba escuche espere evite exporte fije firme grabe guarde haga importe inicie instale intente introduzca lea limite mantenga marque mire mueva multiplique ordene pase permita piense ponga presione pruebe quite recargue recuerde reduzca reinicie reproduzca restaure revise seleccione sincronice suba suelte tire toque use utilice vaya vea verá verifique vuelva'
    .split(' ')
// These have no other reader than "usted" in an app's own words.
const ALWAYS = 'elija elijan pulse quiera prefiera desee decida tendrá podrá'.split(' ')
const YOURS =
  'archivos?|biblioteca|carpetas?|colección|conexión|cuenta|dispositivos?|disco duro|fotos?|galería|grabaci(?:ón|ones)|im[aá]gen(?:es)?|micrófono|móvil|música|navegador|nombre y|ordenador|pantalla|peticiones|portátil|proyectos?|teléfono|v[ií]deos?|webcam'
// What only the reader does, in a clause of its own: "Si cambia…", "Cuando descarga…".
const DOES =
  'abre activa añade arrastra borra busca cambia cierra comparte compra comprime convierte copia corta descarga desactiva detiene edita elige elimina escribe exporta graba guarda importa instala mueve necesita permite pide pone previsualiza pulsa quita recarga recorta selecciona sincroniza suelta sube toca usa'.split(' ')
const L = '(?<![\\p{L}_])'
const R = '(?![\\p{L}_])'
const SPANISH = [
  `${L}ustedes${R}`, `${L}usted${R}`,
  `${L}(?:${ALWAYS.join('|')})${R}`,
  // An order: at a sentence's start, or after a comma, a colon, "y", "o", "luego"…
  `(?:(?<=^|[\\n'"\`„“«(¿¡*:;,.]\\s{0,2}|[-–#\\d.]\\s)|(?<=${L}(?:y|e|o|u|luego|después|primero|también|no|así que|(?:hasta|para) que(?: la| lo| las| los)?)\\s))(?:${ORDERS.join('|')})${R}`,
  // …or with its pronoun on the end: guárdelo, fíjese.
  `${L}(?:${[...ORDERS, ...ALWAYS].join('|')})(?:se|me|nos)?(?:lo|la|los|las|le|les|se)${R}`,
  `${L}(?:si|cuando|mientras|como|lo que|que)\\s(?:no\\s|ya\\s|lo\\s|la\\s)?(?:quiere|prefiere|desea)${R}`,
  `${L}(?:si|cuando|mientras|cada vez que|hasta que)\\s(?:(?:no|ya|solo|lo|la|los|las)\\s)?(?:${DOES.join('|')})${R}`,
  `${L}[Ss]i\\s(?:ya\\s)?ha\\siniciado${R}`,
  // "Puede recortar…" at a sentence's start; "Puede que…" (perhaps) is not address.
  `(?<=^|[\\n'"\`«¿¡.:]\\s?|[-–]\\s|también\\s|ahí\\s|aquí\\s|allí\\s)puede(?=\\s\\p{L}+(?:ar|er|ir)(?:lo|la|los|las|le|se)?${R})`,
  // "se le ha cambiado el nombre" is about a file.
  `${L}les?${R}(?!(?<=se\\sle)\\s(?:ha|haya)${R})`,
  `${L}\\p{L}{2,}[aei]rles?${R}`,
  `${L}sus?\\s(?:propi[oa]s?\\s)?(?:${YOURS})${R}`,
].map((source) => new RegExp(source, 'giu'))

/** Spanish hides "usted" in the verb, so this looks for its orders, its "le", and "su" with a thing the reader owns. */
function formalSpanish(text) {
  // Accents move when a pronoun is added (guarde, guárdelo), so they are taken off the vowels first.
  const plain = text.replace(/[áéíóú]/g, (c) => 'aeiou'['áéíóú'.indexOf(c)])
  const hits = new Map()
  for (const pattern of SPANISH) {
    for (const source of [text, plain]) {
      for (const m of source.matchAll(pattern)) {
        hits.set(m.index, { phrase: text.slice(m.index, m.index + m[0].length), at: m.index, end: m.index + m[0].length })
      }
    }
  }
  return [...hits.values()].sort((a, b) => a.at - b.at)
}

const FINDERS = { de: formalGerman, es: formalSpanish }
/** Formal address in a text, minus the exceptions; each exception met is noted in `used`. */
function formal(lang, text, used = new Set()) {
  return FINDERS[lang](text).flatMap(({ phrase, at, end }) => {
    const excused = ALLOWED[lang].find((ok) => {
      for (let i = text.indexOf(ok); i >= 0; i = text.indexOf(ok, i + 1)) if (i <= at && i + ok.length >= end) return true
      return false
    })
    if (excused) {
      used.add(excused)
      return []
    }
    return [`“${phrase}” in: …${text.slice(Math.max(0, at - 45), end + 35).replace(/\s+/g, ' ')}…`]
  })
}

// ── the app's own words ──────────────────────────────────────────────────────
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const uncommented = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** The German or Spanish text of a source file: all of a `de.ts` or `de/…`, else its `de: {…}` / `de: '…'` entries. */
function textOf(lang, file, source) {
  // A dictionary is keyed by the English ('Use {label}'), which is nobody's Spanish order.
  const words = uncommented(source)
  const code = /(^|\/)i18n\//.test(file) ? words.replace(/^[ \t]*'(?:\\.|[^'\\\r\n])*':/gm, '') : words
  if (new RegExp(`(^|/)${lang}(\\.lproj)?(/|\\.ts$)`).test(file)) return code
  const own = code.matchAll(new RegExp(`^([ \\t]*)'?${lang}'?: (?:\\{[^\\n]*\\n[\\s\\S]*?\\n\\1\\}|\\{.*\\}|['"\`].*)`, 'gm'))
  return [...own].map((m) => m[0]).join('\n')
}

const sources = (dir, wanted) =>
  existsSync(join(ROOT, dir))
    ? readdirSync(join(ROOT, dir), { recursive: true })
        .map((f) => `${dir}/${String(f).replaceAll('\\', '/')}`)
        .filter((f) => wanted.test(f) && !/\.test\.|\/public\/|\/build\/|\/Pods\//.test(f))
    : []
const FILES = [...sources('src', /\.tsx?$/), ...sources('ios/App', /\.lproj\/.*\.strings$/)]

function problems(lang) {
  const used = new Set()
  const found = FILES.flatMap((file) =>
    formal(lang, textOf(lang, file, readFileSync(join(ROOT, file), 'utf8')), used).map((p) => `${file}: ${p}`),
  )
  const stale = ALLOWED[lang].filter((ok) => !used.has(ok)).map((ok) => `“${ok}” is allowed but no longer needed`)
  return [...found, ...stale]
}

// ── proof the finders find ───────────────────────────────────────────────────
const FORMAL = {
  de: ['Wählen Sie eine Datei.', 'Das bleibt auf Ihrem Gerät.', 'Sie können die Größe ändern.', 'Die App zeigt Ihnen den Grund.', 'Ihre Dateien bleiben hier.'],
  es: ['Elija un archivo.', 'Abra el menú y pulse Guardar.', 'Se queda en su dispositivo.', 'Puede cambiar el tamaño.', 'La aplicación le avisa.', 'Primero, guárdelo como CSV.', 'Si prefiere otro, cámbielo.', 'Compruébelo usted mismo.', 'Si cambia el nombre, no pasa nada.', 'Cuando descarga varios, llegan juntos.'],
}
const INFORMAL = {
  de: ['Wähle eine Datei, dann bleibt sie auf deinem Gerät.', 'Die App hat keinen Decoder: Sie nutzt den im Gerät.', 'Zieh sie auf ihre Spur.'],
  es: ['Elige un archivo y guárdalo en tu dispositivo.', 'Puede que esté dañado.', 'Cada tipo tiene sus propios ajustes.', 'Compruébalo tú mismo.'],
}

for (const lang of ['de', 'es']) {
  describe(`informal address in ${lang}`, () => {
    it('reads the app’s own words', () => {
      expect(FILES.filter((file) => textOf(lang, file, readFileSync(join(ROOT, file), 'utf8'))).length).toBeGreaterThan(0)
    })
    it('finds formal address, and leaves informal alone', () => {
      for (const text of FORMAL[lang]) expect(FINDERS[lang](text), text).not.toEqual([])
      for (const text of INFORMAL[lang]) expect(FINDERS[lang](text), text).toEqual([])
    })
    it('has none', () => expect(problems(lang)).toEqual([]))
  })
}
