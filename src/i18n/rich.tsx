import { Fragment, type ReactNode } from 'react'

type Wrap = (text: string) => ReactNode

/**
 * A translated sentence with its marked words: **strong**, *emphasis*, `key`
 * and [link text](name). `wrap` says how to draw each link, and may override
 * the three marks.
 */
export function rich(text: string, wrap: Record<string, Wrap> = {}): ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([\w-]+\))/)
  return parts.map((part, i) => {
    if (!(i % 2)) return part
    const link = /^\[([^\]]+)\]\(([\w-]+)\)$/.exec(part)
    const [name, inner] = link
      ? [link[2], link[1]]
      : part.startsWith('**')
        ? ['strong', part.slice(2, -2)]
        : part.startsWith('*')
          ? ['em', part.slice(1, -1)]
          : ['kbd', part.slice(1, -1)]
    const draw =
      wrap[name] ??
      (name === 'strong'
        ? (t: string) => <strong className="font-semibold">{t}</strong>
        : name === 'em'
          ? (t: string) => <em>{t}</em>
          : (t: string) => <span>{t}</span>)
    return <Fragment key={i}>{draw(inner)}</Fragment>
  })
}
