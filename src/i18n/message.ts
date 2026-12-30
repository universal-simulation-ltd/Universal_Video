// A line built outside the screen (the store, src/lib) stays an ordinary English
// string, so it can be thrown, kept in state and tested as before. What it was
// built from is remembered here, so the screen can say it in the reader's own
// language, and say it again when they change language.
import type { Key } from './de'

export type Vars = Record<string, string | number>
export type Built = { key: string; vars: Vars } | { parts: string[] }

const made = new Map<string, Built>()
const KEEP = 500

function remember(text: string, built: Built): string {
  made.delete(text)
  made.set(text, built)
  if (made.size > KEEP) made.delete(made.keys().next().value as string)
  return text
}

export function fill(text: string, vars?: Vars): string {
  return vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : text
}

export function say(key: Key, vars?: Vars): string {
  return vars ? remember(fill(key, vars), { key, vars }) : key
}

/** Several lines, one after another. */
export function joined(parts: string[]): string {
  const text = parts.join(' ')
  return parts.length > 1 ? remember(text, { parts }) : text
}

export function recall(text: string): Built | undefined {
  return made.get(text)
}
