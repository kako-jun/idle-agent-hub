// Both languages in one page (docs/design.md, Languages). The page is rendered once, with a
// dictionary whose every text is a pair "English + Japanese" (a marker string). `resolve` turns the
// pairs of the finished HTML into two spans in the text, and into the English value plus a
// `data-ja-<name>` attribute in a tag. public/lang.js and style.css choose which one is seen.

import type { Lang } from './lang.ts'
import type { Dict } from './en.ts'
import { en } from './en.ts'
import { ja } from './ja.ts'

// Private-use characters: never in our texts, and not touched by HTML escaping.
const EN = ''
const JA = ''
const END = ''
const MARKS = /[-]/

/** One text in both languages. Equal texts (numbers, names) and empty ones stay plain. */
export function pair(english: string, japanese: string): string {
  return english === japanese ? english : `${EN}${english}${JA}${japanese}${END}`
}

/** The text of one language from a text that may hold pairs. */
export function pick(text: string, lang: Lang): string {
  if (!MARKS.test(text)) return text
  // The same as replacing /E(...)J(...)END/ by one half, in one pass: a regular expression would
  // search to the end of the text from every E that has no partner, which is slow for a long text
  // that holds many of them (text from outside can).
  const finder = (char: string) => {
    let hit = -2
    return (from: number): number => {
      if (hit === -1) return -1
      if (hit < from) hit = text.indexOf(char, from)
      return hit
    }
  }
  const nextEn = finder(EN)
  const nextJa = finder(JA)
  const nextEnd = finder(END)
  let out = ''
  let at = 0
  let from = 0
  for (;;) {
    const open = nextEn(from)
    if (open === -1) break
    const split = nextJa(open)
    if (split === -1) break
    const end = nextEnd(split)
    if (end === -1) {
      // No END after this J: no pair can start before it either.
      from = split + 1
      continue
    }
    out +=
      text.slice(at, open) +
      (lang === 'en' ? text.slice(open + 1, split) : text.slice(split + 1, end))
    at = from = end + 1
  }
  return out + text.slice(at)
}

export const hasPair = (text: string): boolean => text.includes(EN)

type Tree = string | Tree[] | ((...args: never[]) => string) | { [key: string]: Tree }

function join(a: Tree, b: Tree): Tree {
  if (typeof a === 'string' && typeof b === 'string') return pair(a, b)
  if (typeof a === 'function' && typeof b === 'function') {
    return (...args: unknown[]) => {
      const each = (lang: Lang) =>
        args.map((arg) => (typeof arg === 'string' ? pick(arg, lang) : arg))
      const call = (fn: unknown, lang: Lang) =>
        (fn as (...values: unknown[]) => string)(...each(lang))
      return pair(call(a, 'en'), call(b, 'ja'))
    }
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.map((item, at) => join(item, b[at]!))
  const left = a as { [key: string]: Tree }
  const right = b as { [key: string]: Tree }
  return Object.fromEntries(Object.keys(left).map((key) => [key, join(left[key]!, right[key]!)]))
}

/** The dictionary of the page: every text is a pair (src/i18n/ja.ts has the shape of en.ts). */
export const bilingual = join(en as unknown as Tree, ja as unknown as Tree) as unknown as Dict

const ATTRIBUTE = /(\s)([^\s=/>"']+)="([^"]*)"/g

/** Inside a tag: English stays, and the Japanese goes to `data-ja-<name>` when it differs. */
function resolveTag(tag: string): string {
  if (!MARKS.test(tag)) return tag
  let marked = false
  const out = tag.replace(ATTRIBUTE, (all, space: string, name: string, value: string) => {
    if (!MARKS.test(value)) return all
    marked = true
    const english = pick(value, 'en')
    const japanese = pick(value, 'ja')
    return `${space}${name}="${english}"${space}data-ja-${name}="${japanese}"`
  })
  return marked ? out.replace(/^<([^\s>/]+)/, '<$1 data-i18n') : out
}

/**
 * The finished HTML: pairs in text become two spans, pairs in tags become attributes. Never throws and
 * always ends: a marker that is not part of a whole pair (text from outside that carries one) is
 * dropped as a plain character, and no marker is left in the result.
 */
export function resolve(page: string): string {
  if (!MARKS.test(page)) return page
  // Every search below only moves forward, so each character is searched for at most once over the
  // whole page: the remembered hit (or the fact that there is none) answers the next search too.
  const finder = (char: string) => {
    let hit = -2
    return (from: number): number => {
      if (hit === -1) return -1
      if (hit < from) hit = page.indexOf(char, from)
      return hit
    }
  }
  const nextTag = finder('<')
  const nextTagEnd = finder('>')
  const nextEn = finder(EN)
  const nextJa = finder(JA)
  const nextEnd = finder(END)
  let out = ''
  let at = 0
  while (at < page.length) {
    const tag = nextTag(at)
    const mark = nextEn(at)
    if (mark === -1 && tag === -1) break
    if (tag !== -1 && (mark === -1 || tag < mark)) {
      const end = nextTagEnd(tag)
      if (end === -1) break
      out += page.slice(at, tag) + resolveTag(page.slice(tag, end + 1))
      at = end + 1
      continue
    }
    const split = nextJa(mark)
    const end = nextEnd(mark)
    const following = nextEn(mark + 1)
    const whole = split !== -1 && end > split && (following === -1 || following > split)
    if (!whole) {
      out += page.slice(at, mark)
      at = mark + 1
      continue
    }
    out +=
      page.slice(at, mark) +
      `<span class="l-en">${page.slice(mark + 1, split)}</span><span class="l-ja" lang="ja">${page.slice(split + 1, end)}</span>`
    at = end + 1
  }
  return (out + page.slice(at)).replace(/[\uE000-\uE002]/g, '')
}
